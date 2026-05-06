/**
 * Scheduler entry point — single runnable file representing "what gets
 * executed when the scheduler fires."
 *
 * In production, GCP Cloud Scheduler fires an HTTP request to
 * /internal/scheduler/marketplace-sync, which calls runMarketplaceSync().
 *
 * This CLI calls the exact same function directly — useful for:
 *   - Manual local runs (no HTTP, no auth)
 *   - Debugging in isolation
 *   - Running from a system cron that prefers a CLI to an HTTP curl
 *   - Integration tests
 *
 * Run with:  bun run scheduler   (from enterprise/)
 */

import { runMarketplaceSync } from './jobs/marketplaceSync';

const started = Date.now();

console.log('───────────────────────────────────────────────');
console.log(' Scheduler tick — marketplace-sync');
console.log(` Started at: ${new Date().toISOString()}`);
console.log('───────────────────────────────────────────────');

try {
  const stats = await runMarketplaceSync();
  const duration = Date.now() - started;

  console.log('───────────────────────────────────────────────');
  console.log(' Result');
  console.log('───────────────────────────────────────────────');
  console.log(` Outcome:        ${stats.errors === 0 ? 'success' : 'partial'}`);
  console.log(` Agents added:   ${stats.agents_added}`);
  console.log(` Versions added: ${stats.versions_added}`);
  console.log(` Entitlements:   ${stats.entitlements_synced}`);
  console.log(` Errors:         ${stats.errors}`);
  console.log(` Duration:       ${duration} ms`);
  console.log('───────────────────────────────────────────────');

  process.exit(stats.errors === 0 ? 0 : 1);
} catch (err) {
  console.error('───────────────────────────────────────────────');
  console.error(' FAILED');
  console.error('───────────────────────────────────────────────');
  console.error((err as Error).message);
  console.error((err as Error).stack);
  process.exit(2);
}
