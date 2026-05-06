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
import { agents, agentVersions, agentMarketplace, agentPurchaseRequests, entitlements } from './db/schema';
import { getZip } from './providers/s3';
import { seedIfEmpty, cutVersion } from './seed';
import { signEntitlement, type EntitlementPayload } from './crypto/signEntitlement';

const PORT = Number(process.env.CENTRAL_PORT ?? 9000);
const API_KEY = process.env.CENTRAL_API_KEY ?? 'poc-central-api-key';
const TENANT_ID = process.env.POC_TENANT_ID ?? 'ecc';
const SUPER_ADMIN_ID = 'bbbb2222-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

await seedIfEmpty();

function requireApiKey(headers: Record<string, string | undefined>): boolean {
  return headers['authorization'] === `Bearer ${API_KEY}`;
}

function requireTenant(headers: Record<string, string | undefined>): boolean {
  return requireApiKey(headers) && (headers['x-tenant-id'] ?? TENANT_ID) === TENANT_ID;
}

const app = new Elysia()
  .get('/healthz', () => ({ ok: true }))

  .get('/showcase', () => Bun.file(new URL('../public/showcase.html', import.meta.url).pathname))

  .get('/admin/agents', async () => {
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
        category: r.agent.category,
        tags: r.agent.tags,
        current_version_id: r.listing.agent_version_id,
        current_version_number: r.version.version_number,
        approved_at: r.listing.approved_at,
        published_at: r.version.published_at,
      })),
    };
  })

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

  // ---- Enterprise purchase request + entitlement APIs ----
  .post('/v1/marketplace/requests', async ({ body, headers, set }) => {
    if (!requireTenant(headers)) {
      set.status = 401;
      return { error: 'unauthorized' };
    }

    const input = body as {
      central_agent_id?: string;
      requested_by_email?: string;
    };

    if (!input.central_agent_id || !input.requested_by_email) {
      set.status = 400;
      return { error: 'central_agent_id and requested_by_email are required' };
    }

    const [agent] = await db.select().from(agents).where(eq(agents.id, input.central_agent_id)).limit(1);
    if (!agent) {
      set.status = 404;
      return { error: 'agent not found' };
    }

    const [existing] = await db
      .select()
      .from(agentPurchaseRequests)
      .where(and(
        eq(agentPurchaseRequests.tenant_id, TENANT_ID),
        eq(agentPurchaseRequests.central_agent_id, input.central_agent_id),
        eq(agentPurchaseRequests.status, 'pending'),
      ))
      .limit(1);

    if (existing) {
      return { request_id: existing.id, status: existing.status };
    }

    const [request] = await db
      .insert(agentPurchaseRequests)
      .values({
        tenant_id: TENANT_ID,
        central_agent_id: input.central_agent_id,
        requested_by_email: input.requested_by_email,
      })
      .returning();

    set.status = 201;
    return { request_id: request.id, status: request.status };
  })

  .get('/v1/marketplace/entitlements', async ({ headers, set }) => {
    if (!requireTenant(headers)) {
      set.status = 401;
      return { error: 'unauthorized' };
    }

    const rows = await db
      .select()
      .from(entitlements)
      .where(eq(entitlements.tenant_id, TENANT_ID));

    return {
      entitlements: rows.map((ent) => ({
        id: ent.id,
        tenant_id: ent.tenant_id,
        central_agent_id: ent.central_agent_id,
        issued_at: ent.issued_at.toISOString(),
        expires_at: ent.expires_at.toISOString(),
        revoked_at: ent.revoked_at?.toISOString() ?? null,
        key_version: ent.key_version,
        signature: ent.signature,
      })),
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

  .get('/admin/requests', async () => {
    const rows = await db
      .select({
        request: agentPurchaseRequests,
        agent: agents,
      })
      .from(agentPurchaseRequests)
      .innerJoin(agents, eq(agents.id, agentPurchaseRequests.central_agent_id));

    return {
      requests: rows.map((r) => ({
        id: r.request.id,
        tenant_id: r.request.tenant_id,
        central_agent_id: r.request.central_agent_id,
        agent_name: r.agent.name,
        requested_by_email: r.request.requested_by_email,
        status: r.request.status,
        approved_at: r.request.approved_at,
        created_at: r.request.created_at,
      })),
    };
  })

  .get('/admin/entitlements', async () => {
    const rows = await db
      .select({
        entitlement: entitlements,
        agent: agents,
      })
      .from(entitlements)
      .innerJoin(agents, eq(agents.id, entitlements.central_agent_id));

    return {
      entitlements: rows.map((r) => ({
        id: r.entitlement.id,
        tenant_id: r.entitlement.tenant_id,
        central_agent_id: r.entitlement.central_agent_id,
        agent_name: r.agent.name,
        issued_at: r.entitlement.issued_at,
        expires_at: r.entitlement.expires_at,
        revoked_at: r.entitlement.revoked_at,
        key_version: r.entitlement.key_version,
        signature_preview: `${r.entitlement.signature.slice(0, 18)}...`,
      })),
    };
  })

  .post('/admin/requests/:requestId/approve', async ({ params, query, set }) => {
    const [request] = await db
      .select()
      .from(agentPurchaseRequests)
      .where(eq(agentPurchaseRequests.id, params.requestId))
      .limit(1);

    if (!request) {
      set.status = 404;
      return { error: 'request not found' };
    }

    const expiresInSeconds = query.expiresInSeconds ? Number(query.expiresInSeconds) : 365 * 24 * 60 * 60;
    if (!Number.isFinite(expiresInSeconds) || expiresInSeconds <= 0) {
      set.status = 400;
      return { error: 'expiresInSeconds must be a positive number' };
    }

    const issuedAt = new Date();
    const expiresAt = new Date(issuedAt.getTime() + expiresInSeconds * 1000);
    const payload: EntitlementPayload = {
      tenant_id: request.tenant_id,
      central_agent_id: request.central_agent_id,
      issued_at: issuedAt.toISOString(),
      expires_at: expiresAt.toISOString(),
      key_version: 1,
    };
    const signature = signEntitlement(payload);

    const [existing] = await db
      .select()
      .from(entitlements)
      .where(and(
        eq(entitlements.tenant_id, request.tenant_id),
        eq(entitlements.central_agent_id, request.central_agent_id),
      ))
      .limit(1);

    let entitlementId: string;
    if (existing) {
      const [updated] = await db
        .update(entitlements)
        .set({
          issued_at: issuedAt,
          expires_at: expiresAt,
          revoked_at: null,
          key_version: 1,
          signature,
          source_request_id: request.id,
        })
        .where(eq(entitlements.id, existing.id))
        .returning();
      entitlementId = updated.id;
    } else {
      const [created] = await db
        .insert(entitlements)
        .values({
          tenant_id: request.tenant_id,
          central_agent_id: request.central_agent_id,
          issued_at: issuedAt,
          expires_at: expiresAt,
          key_version: 1,
          signature,
          source_request_id: request.id,
        })
        .returning();
      entitlementId = created.id;
    }

    await db
      .update(agentPurchaseRequests)
      .set({ status: 'approved', approved_at: issuedAt })
      .where(eq(agentPurchaseRequests.id, request.id));

    return { ok: true, entitlement_id: entitlementId, central_agent_id: request.central_agent_id, expires_at: expiresAt.toISOString() };
  })

  .post('/admin/entitlements/:centralAgentId/expire', async ({ params, set }) => {
    const [existing] = await db
      .select()
      .from(entitlements)
      .where(and(
        eq(entitlements.tenant_id, TENANT_ID),
        eq(entitlements.central_agent_id, params.centralAgentId),
      ))
      .limit(1);

    if (!existing) {
      set.status = 404;
      return { error: 'entitlement not found' };
    }

    const now = new Date();
    const payload: EntitlementPayload = {
      tenant_id: existing.tenant_id,
      central_agent_id: existing.central_agent_id,
      issued_at: existing.issued_at.toISOString(),
      expires_at: now.toISOString(),
      key_version: existing.key_version,
    };

    const [updated] = await db
      .update(entitlements)
      .set({
        expires_at: now,
        revoked_at: now,
        signature: signEntitlement(payload),
      })
      .where(eq(entitlements.id, existing.id))
      .returning();

    return { ok: true, central_agent_id: updated.central_agent_id, expires_at: updated.expires_at.toISOString(), revoked_at: updated.revoked_at?.toISOString() };
  })

  .listen(PORT);

console.log(`[central] listening on :${PORT}`);
console.log(`[central] db = ${process.env.CENTRAL_DATABASE_URL ?? 'postgres://central:central@localhost:5434/central'}`);
console.log(`[central] s3 = ${process.env.CENTRAL_S3_ENDPOINT ?? 'http://localhost:9020'} / bucket = ${process.env.CENTRAL_S3_BUCKET ?? 'central-zips'}`);
console.log(`[central] api key = ${API_KEY}`);
