import { Elysia, t } from 'elysia';
import { runMarketplaceSync } from '../jobs/marketplaceSync';

/**
 * Endpoints triggered by GCP Cloud Scheduler in prod.
 * For the POC we use a simple shared-secret header instead of OIDC.
 */
const SHARED_SECRET = process.env.SCHEDULER_SHARED_SECRET ?? 'poc-scheduler-secret';

export const schedulerRoutes = new Elysia({ prefix: '/internal/scheduler' })
  .post(
    '/marketplace-sync',
    async ({ headers, set }) => {
      // Production: verify the Google OIDC token here.
      // POC: a shared header is enough to demonstrate auth-gating.
      if (headers['x-scheduler-secret'] !== SHARED_SECRET) {
        set.status = 401;
        return { error: 'unauthorized' };
      }

      const started = Date.now();
      try {
        const stats = await runMarketplaceSync();
        return {
          ok: true,
          duration_ms: Date.now() - started,
          ...stats,
        };
      } catch (err) {
        set.status = 500;
        return { ok: false, error: (err as Error).message };
      }
    },
    {
      detail: { summary: 'Run the daily marketplace sync' },
    },
  );
