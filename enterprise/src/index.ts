import { Elysia } from 'elysia';
import { schedulerRoutes } from './routes/scheduler';
import { db } from './db/client';
import { agents, agentVersions, agentMarketplace, schedulerRuns } from './db/schema';
import { sql } from 'drizzle-orm';

const PORT = Number(process.env.ENTERPRISE_PORT ?? 9001);

const app = new Elysia()
  .get('/healthz', () => ({ ok: true }))

  /**
   * Convenience admin endpoint used by the show-state.sh script.
   * In prod this would be /admin/scheduler/runs gated by superadmin.
   */
  .get('/admin/state', async () => {
    const agentRows = await db.select().from(agents);
    const versionCount = await db.select({ count: sql<number>`count(*)::int` }).from(agentVersions);
    const marketplaceCount = await db.select({ count: sql<number>`count(*)::int` }).from(agentMarketplace);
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
      },
      recent_runs: recentRuns,
    };
  })

  .use(schedulerRoutes)

  .listen(PORT);

console.log(`[enterprise] listening on :${PORT}`);
console.log(`[enterprise] db = ${process.env.ENTERPRISE_DATABASE_URL ?? 'postgres://enterprise:enterprise@localhost:5433/enterprise'}`);
console.log(`[enterprise] s3 = ${process.env.ENTERPRISE_S3_ENDPOINT ?? 'http://localhost:9010'} / bucket = ${process.env.ENTERPRISE_S3_BUCKET ?? 'enterprise-zips'}`);
