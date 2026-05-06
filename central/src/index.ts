/**
 * Central marketplace API. Backed by a real Postgres + MinIO with the same
 * three-table shape used by production B2C: agents, agent_versions, agent_marketplace.
 *
 * Endpoints:
 *   GET  /healthz
 *   GET  /v1/marketplace/agents                                    — list listed (approved) agents
 *   GET  /v1/marketplace/agents/:agentId/versions/:versionId       — version detail + signed URL
 *   GET  /storage/zips/:key                                        — proxy to central S3
 *   POST /admin/bump/:agentId                                      — demo helper: cut new version + auto-approve
 *
 * Important: marketplace listings are queried via `agent_marketplace JOIN agents JOIN agent_versions`
 * — never directly from the working copy. This matches the production rule that consumers fork from
 * the listing's pinned version, not the live working copy.
 */

import { Elysia } from 'elysia';
import { eq, isNull, desc, and } from 'drizzle-orm';
import { db } from './db/client';
import { agents, agentVersions, agentMarketplace } from './db/schema';
import { getZip } from './providers/s3';
import { seedIfEmpty, cutVersion } from './seed';

const PORT = Number(process.env.CENTRAL_PORT ?? 9000);
const API_KEY = process.env.CENTRAL_API_KEY ?? 'poc-central-api-key';
const SUPER_ADMIN_ID = 'bbbb2222-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

await seedIfEmpty();

function requireApiKey(headers: Record<string, string | undefined>): boolean {
  return headers['authorization'] === `Bearer ${API_KEY}`;
}

const app = new Elysia()
  .get('/healthz', () => ({ ok: true }))

  // ---- Marketplace API (consumed by enterprise sync) ----
  // Returns ONLY agents that have an active marketplace listing — not draft/private working copies.
  .get('/v1/marketplace/agents', async ({ headers, set }) => {
    if (!requireApiKey(headers)) {
      set.status = 401;
      return { error: 'unauthorized' };
    }

    const rows = await db
      .select({
        agent: agents,
        listing: agentMarketplace,
        version: agentVersions,
      })
      .from(agentMarketplace)
      .innerJoin(agents, eq(agents.id, agentMarketplace.agent_id))
      .innerJoin(agentVersions, eq(agentVersions.id, agentMarketplace.agent_version_id))
      .where(and(
        isNull(agentMarketplace.deleted_at),
        isNull(agents.deleted_at),
      ));

    return {
      agents: rows.map((r) => ({
        central_agent_id: r.agent.id,
        name: r.agent.name,
        description: r.agent.description,
        avatar: r.agent.avatar,
        category: r.agent.category,
        tags: r.agent.tags,
        // Surface the listing's pinned version — NOT necessarily agents.current_version_id.
        // In prod, the creator may have iterated past the approved version on their working copy;
        // consumers see the approved/pinned snapshot.
        current_version_id: r.listing.agent_version_id,
        current_version_number: r.version.version_number,
        published_at: r.version.published_at,
        approved_at: r.listing.approved_at,
      })),
    };
  })

  .get('/v1/marketplace/agents/:agentId/versions/:versionId', async ({ params, headers, set }) => {
    if (!requireApiKey(headers)) {
      set.status = 401;
      return { error: 'unauthorized' };
    }

    const [agent] = await db.select().from(agents).where(eq(agents.id, params.agentId)).limit(1);
    if (!agent) {
      set.status = 404;
      return { error: 'agent not found' };
    }

    const [version] = await db
      .select()
      .from(agentVersions)
      .where(eq(agentVersions.id, params.versionId))
      .limit(1);
    if (!version || version.agent_id !== agent.id) {
      set.status = 404;
      return { error: 'version not found' };
    }

    const baseUrl = process.env.CENTRAL_PUBLIC_URL ?? `http://localhost:${PORT}`;
    const zipSignedUrl = `${baseUrl}/storage/zips/${encodeURIComponent(version.zip_storage_key)}?t=${API_KEY}`;

    return {
      central_agent_id: agent.id,
      central_version_id: version.id,
      version_number: version.version_number,
      feature_note: version.feature_note,
      openclaw_manifest: version.openclaw_manifest,
      identity_md: version.identity_md,
      soul_md: version.soul_md,
      skills: version.skills,
      trigger_type: version.trigger_type,
      env_vars_schema: version.env_vars_schema,
      zip_signed_url: zipSignedUrl,
      zip_signed_url_expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    };
  })

  // ---- Central S3 proxy (zip downloads) ----
  .get('/storage/zips/:key', async ({ params, query, set }) => {
    if (query.t !== API_KEY) {
      set.status = 401;
      return new Response('unauthorized', { status: 401 });
    }

    const buf = await getZip(decodeURIComponent(params.key));
    if (!buf) {
      set.status = 404;
      return new Response('not found', { status: 404 });
    }

    return new Response(buf, {
      headers: {
        'content-type': 'application/zip',
        'content-length': String(buf.length),
      },
    });
  })

  /**
   * Demo helper: bump an agent to a new version + auto-approve it on the marketplace.
   * In prod this would split into two steps:
   *   1. Builder cuts a new version on the working copy
   *   2. Super admin re-approves → marketplace listing updated
   * For the POC we collapse them so one HTTP call simulates a fully-published new version.
   */
  .post('/admin/bump/:agentId', async ({ params, set }) => {
    const [agent] = await db.select().from(agents).where(eq(agents.id, params.agentId)).limit(1);
    if (!agent) {
      set.status = 404;
      return { error: 'agent not found' };
    }

    const [latest] = await db
      .select()
      .from(agentVersions)
      .where(eq(agentVersions.agent_id, agent.id))
      .orderBy(desc(agentVersions.published_at))
      .limit(1);

    const last = latest?.version_number ?? '1.0.0';
    const [maj, min] = last.split('.').map(Number);
    const next = `${maj}.${(min ?? 0) + 1}.0`;

    // 1. Builder cuts the version
    const cut = await cutVersion({
      agentId: agent.id,
      agentName: agent.name,
      versionNumber: next,
      featureNote: `Bumped to ${next}`,
    });
    await db
      .update(agents)
      .set({ current_version_id: cut.versionId, updated_at: new Date() })
      .where(eq(agents.id, agent.id));

    // 2. Super admin re-approves: update the marketplace listing's pinned version.
    await db
      .update(agentMarketplace)
      .set({ agent_version_id: cut.versionId, approved_by: SUPER_ADMIN_ID, approved_at: new Date(), updated_at: new Date() })
      .where(eq(agentMarketplace.agent_id, agent.id));

    return { ok: true, agent_id: agent.id, new_version_id: cut.versionId, version_number: next };
  })

  .listen(PORT);

console.log(`[central] listening on :${PORT}`);
console.log(`[central] db = ${process.env.CENTRAL_DATABASE_URL ?? 'postgres://central:central@localhost:5434/central'}`);
console.log(`[central] s3 = ${process.env.CENTRAL_S3_ENDPOINT ?? 'http://localhost:9020'} / bucket = ${process.env.CENTRAL_S3_BUCKET ?? 'central-zips'}`);
console.log(`[central] api key = ${API_KEY}`);
