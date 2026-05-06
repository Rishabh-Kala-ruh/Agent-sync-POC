import { Elysia } from 'elysia';
import { schedulerRoutes } from './routes/scheduler';
import { db } from './db/client';
import { agents, agentVersions, agentMarketplace, schedulerRuns, accessRequests, syncedEntitlements, userAgents } from './db/schema';
import { and, eq, sql } from 'drizzle-orm';
import { createAccessRequest } from './providers/centralClient';
import { verifyEntitlement } from './crypto/verifyEntitlement';
import { runMarketplaceSync } from './jobs/marketplaceSync';

const PORT = Number(process.env.ENTERPRISE_PORT ?? 9001);
const TENANT_ID = process.env.POC_TENANT_ID ?? 'ecc';
const CENTRAL_BASE_URL = process.env.CENTRAL_BASE_URL ?? 'http://localhost:9000';

async function assertActiveEntitlement(centralAgentId: string) {
  const ent = await db.query.syncedEntitlements.findFirst({
    where: eq(syncedEntitlements.central_agent_id, centralAgentId),
  });
  if (!ent) {
    return { ok: false as const, error: 'No entitlement for this agent' };
  }

  const payload = {
    tenant_id: ent.tenant_id,
    central_agent_id: ent.central_agent_id,
    issued_at: ent.issued_at.toISOString(),
    expires_at: ent.expires_at.toISOString(),
    key_version: ent.key_version,
  };
  if (ent.tenant_id !== TENANT_ID || !verifyEntitlement(payload, ent.signature)) {
    return { ok: false as const, error: 'Invalid entitlement signature' };
  }
  if (ent.revoked_at) {
    return { ok: false as const, error: 'Entitlement revoked' };
  }
  if (new Date() > ent.expires_at) {
    return { ok: false as const, error: 'Entitlement expired' };
  }
  return { ok: true as const, entitlement: ent };
}

const app = new Elysia()
  .get('/healthz', () => ({ ok: true }))

  .get('/showcase', () => Bun.file(new URL('../public/showcase.html', import.meta.url).pathname))

  .post('/demo/sync', async () => {
    const stats = await runMarketplaceSync();
    return { ok: true, ...stats };
  })

  .get('/demo/central/requests', async ({ set }) => {
    const res = await fetch(`${CENTRAL_BASE_URL}/admin/requests`);
    set.status = res.status;
    return await res.json();
  })

  .post('/demo/central/requests/:requestId/approve', async ({ params, query, set }) => {
    const expiresInSeconds = String(query.expiresInSeconds ?? 31536000);
    const res = await fetch(
      `${CENTRAL_BASE_URL}/admin/requests/${params.requestId}/approve?expiresInSeconds=${encodeURIComponent(expiresInSeconds)}`,
      { method: 'POST' },
    );
    set.status = res.status;
    return await res.json();
  })

  .post('/demo/central/entitlements/:centralAgentId/expire', async ({ params, set }) => {
    const res = await fetch(`${CENTRAL_BASE_URL}/admin/entitlements/${params.centralAgentId}/expire`, {
      method: 'POST',
    });
    set.status = res.status;
    return await res.json();
  })

  /**
   * Convenience admin endpoint used by the show-state.sh script.
   * In prod this would be /admin/scheduler/runs gated by superadmin.
   */
  .get('/admin/state', async () => {
    const agentRows = await db.select().from(agents);
    const versionCount = await db.select({ count: sql<number>`count(*)::int` }).from(agentVersions);
    const marketplaceCount = await db.select({ count: sql<number>`count(*)::int` }).from(agentMarketplace);
    const entitlementRows = await db.select().from(syncedEntitlements);
    const accessRequestRows = await db.select().from(accessRequests);
    const userAgentRows = await db.select().from(userAgents);
    const recentRuns = await db
      .select()
      .from(schedulerRuns)
      .orderBy(sql`started_at desc`)
      .limit(5);

    return {
      agents: agentRows.map((a) => ({
        id: a.id,
        name: a.name,
        central_agent_id: a.central_agent_id,
        current_version_id: a.current_version_id,
        central_synced_at: a.central_synced_at,
      })),
      counts: {
        agents: agentRows.length,
        versions: versionCount[0]?.count ?? 0,
        marketplace_listings: marketplaceCount[0]?.count ?? 0,
        entitlements: entitlementRows.length,
        access_requests: accessRequestRows.length,
        user_agents: userAgentRows.length,
      },
      entitlements: entitlementRows,
      access_requests: accessRequestRows,
      user_agents: userAgentRows,
      recent_runs: recentRuns,
    };
  })

  .post('/marketplace/agents/:centralAgentId/request-access', async ({ params, query, set }) => {
    const requestedByEmail = String(query.requested_by_email ?? 'tom@ecc.com');
    const existingAgent = await db.query.agents.findFirst({
      where: eq(agents.central_agent_id, params.centralAgentId),
    });
    if (!existingAgent) {
      set.status = 404;
      return { error: 'agent not synced locally yet' };
    }

    const [localRequest] = await db
      .insert(accessRequests)
      .values({
        central_agent_id: params.centralAgentId,
        requested_by_email: requestedByEmail,
        status: 'pending_submit',
      })
      .returning();

    const central = await createAccessRequest({
      central_agent_id: params.centralAgentId,
      requested_by_email: requestedByEmail,
    });

    await db
      .update(accessRequests)
      .set({ status: 'submitted', central_request_id: central.request_id })
      .where(eq(accessRequests.id, localRequest.id));

    set.status = 201;
    return { ok: true, local_request_id: localRequest.id, central_request_id: central.request_id, status: 'submitted' };
  })

  .post('/marketplace/agents/:centralAgentId/install', async ({ params, query, set }) => {
    const userId = String(query.user_id ?? 'priya@ecc.com');
    const localAgent = await db.query.agents.findFirst({
      where: eq(agents.central_agent_id, params.centralAgentId),
    });
    if (!localAgent) {
      set.status = 404;
      return { error: 'agent not synced locally yet' };
    }

    const entitlement = await assertActiveEntitlement(params.centralAgentId);
    if (!entitlement.ok) {
      set.status = 403;
      return { error: entitlement.error };
    }

    const existing = await db.query.userAgents.findFirst({
      where: and(eq(userAgents.user_id, userId), eq(userAgents.central_agent_id, params.centralAgentId)),
    });
    if (existing) {
      return { ok: true, installed: false, message: 'already installed', user_agent: existing };
    }

    const [installed] = await db
      .insert(userAgents)
      .values({
        user_id: userId,
        agent_id: localAgent.id,
        central_agent_id: params.centralAgentId,
      })
      .returning();

    set.status = 201;
    return { ok: true, installed: true, user_agent: installed };
  })

  .post('/marketplace/agents/:centralAgentId/invoke', async ({ params, query, set }) => {
    const userId = String(query.user_id ?? 'priya@ecc.com');
    const installed = await db.query.userAgents.findFirst({
      where: and(eq(userAgents.user_id, userId), eq(userAgents.central_agent_id, params.centralAgentId)),
    });
    if (!installed) {
      set.status = 403;
      return { error: 'Agent not installed for this user' };
    }

    const entitlement = await assertActiveEntitlement(params.centralAgentId);
    if (!entitlement.ok) {
      set.status = 403;
      return { error: entitlement.error };
    }

    return {
      ok: true,
      message: 'agent invocation allowed by active signed entitlement',
      user_id: userId,
      central_agent_id: params.centralAgentId,
    };
  })

  .use(schedulerRoutes)

  .listen(PORT);

console.log(`[enterprise] listening on :${PORT}`);
console.log(`[enterprise] db = ${process.env.ENTERPRISE_DATABASE_URL ?? 'postgres://enterprise:enterprise@localhost:5433/enterprise'}`);
console.log(`[enterprise] s3 = ${process.env.ENTERPRISE_S3_ENDPOINT ?? 'http://localhost:9010'} / bucket = ${process.env.ENTERPRISE_S3_BUCKET ?? 'enterprise-zips'}`);
