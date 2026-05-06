/**
 * The daily marketplace sync job.
 *
 * For each agent in the central marketplace, decide:
 *   - not in our DB at all → CREATE_AGENT
 *   - in our DB but local current_version_id != central current_version_id → UPDATE_VERSION
 *   - same → SKIP
 *
 * The job is idempotent: running it twice in a row produces the same end state.
 */

import { eq } from 'drizzle-orm';
import { db } from '../db/client';
import { agents, agentVersions, agentMarketplace, schedulerRuns, syncedEntitlements } from '../db/schema';
import {
  listMarketplaceAgents,
  getVersionDetail,
  downloadZip,
  listEntitlements,
  type CentralAgentSummary,
  type CentralEntitlement,
} from '../providers/centralClient';
import { uploadZip } from '../providers/s3';
import { verifyEntitlement } from '../crypto/verifyEntitlement';

interface RunStats {
  agents_added: number;
  versions_added: number;
  entitlements_synced: number;
  errors: number;
}

export async function runMarketplaceSync(): Promise<RunStats> {
  const stats: RunStats = { agents_added: 0, versions_added: 0, entitlements_synced: 0, errors: 0 };

  // Open a run row
  const [run] = await db
    .insert(schedulerRuns)
    .values({ job_name: 'marketplace-sync' })
    .returning();

  console.log(`[sync] started run ${run.id}`);

  try {
    const centralAgents = await listMarketplaceAgents();
    console.log(`[sync] central reports ${centralAgents.length} marketplace agents`);

    for (const c of centralAgents) {
      try {
        await reconcileOne(c, stats);
      } catch (err) {
        stats.errors += 1;
        console.error(`[sync] agent ${c.central_agent_id} failed:`, (err as Error).message);
      }
    }

    await syncEntitlements(stats);

    await db
      .update(schedulerRuns)
      .set({
        finished_at: new Date(),
        outcome: stats.errors === 0 ? 'success' : 'partial',
        stats,
      })
      .where(eq(schedulerRuns.id, run.id));

    console.log(`[sync] done — ${JSON.stringify(stats)}`);
    return stats;
  } catch (err) {
    await db
      .update(schedulerRuns)
      .set({
        finished_at: new Date(),
        outcome: 'failed',
        error: (err as Error).message,
        stats,
      })
      .where(eq(schedulerRuns.id, run.id));
    throw err;
  }
}

async function syncEntitlements(stats: RunStats): Promise<void> {
  const centralEntitlements = await listEntitlements();
  console.log(`[sync] central reports ${centralEntitlements.length} entitlements`);

  for (const ent of centralEntitlements) {
    try {
      await upsertEntitlement(ent);
      stats.entitlements_synced += 1;
      console.log(`[sync] +entitlement ${ent.central_agent_id} (expires ${ent.expires_at})`);
    } catch (err) {
      stats.errors += 1;
      console.error(`[sync] entitlement ${ent.central_agent_id} failed:`, (err as Error).message);
    }
  }
}

async function upsertEntitlement(ent: CentralEntitlement): Promise<void> {
  const payload = {
    tenant_id: ent.tenant_id,
    central_agent_id: ent.central_agent_id,
    issued_at: ent.issued_at,
    expires_at: ent.expires_at,
    key_version: ent.key_version,
  };

  if (!verifyEntitlement(payload, ent.signature)) {
    throw new Error('signature verification failed');
  }

  const existing = await db.query.syncedEntitlements.findFirst({
    where: eq(syncedEntitlements.central_agent_id, ent.central_agent_id),
  });

  const values = {
    central_agent_id: ent.central_agent_id,
    tenant_id: ent.tenant_id,
    issued_at: new Date(ent.issued_at),
    expires_at: new Date(ent.expires_at),
    revoked_at: ent.revoked_at ? new Date(ent.revoked_at) : null,
    key_version: ent.key_version,
    signature: ent.signature,
    verified_at: new Date(),
  };

  if (existing) {
    await db
      .update(syncedEntitlements)
      .set(values)
      .where(eq(syncedEntitlements.central_agent_id, ent.central_agent_id));
    return;
  }

  await db.insert(syncedEntitlements).values(values);
}

async function reconcileOne(c: CentralAgentSummary, stats: RunStats): Promise<void> {
  const existing = await db.query.agents.findFirst({
    where: eq(agents.central_agent_id, c.central_agent_id),
  });

  if (!existing) {
    await createAgent(c);
    stats.agents_added += 1;
    stats.versions_added += 1;
    console.log(`[sync] +agent ${c.name} (v${c.current_version_number})`);
    return;
  }

  // Look up the locally-tracked central_version_id by joining via current_version_id
  const localCurrent = existing.current_version_id
    ? await db.query.agentVersions.findFirst({ where: eq(agentVersions.id, existing.current_version_id) })
    : null;

  if (!localCurrent || localCurrent.central_version_id !== c.current_version_id) {
    await updateVersion(existing.id, c);
    stats.versions_added += 1;
    console.log(`[sync] +version ${c.name} → v${c.current_version_number}`);
    return;
  }

  // Skip — touch synced_at
  await db
    .update(agents)
    .set({ central_synced_at: new Date() })
    .where(eq(agents.id, existing.id));
  console.log(`[sync] =skip   ${c.name} (already at v${c.current_version_number})`);
}

async function createAgent(c: CentralAgentSummary): Promise<void> {
  const detail = await getVersionDetail(c.central_agent_id, c.current_version_id);
  const zipBytes = await downloadZip(detail.zip_signed_url);
  const s3Key = `marketplace-agents/${c.central_agent_id}/${detail.central_version_id}.zip`;
  const enterpriseZipUrl = await uploadZip(s3Key, zipBytes);

  await db.transaction(async (tx) => {
    const [agentRow] = await tx
      .insert(agents)
      .values({
        name: c.name,
        description: c.description,
        avatar: c.avatar,
        category: c.category,
        tags: c.tags,
        visibility: 'public',
        central_agent_id: c.central_agent_id,
        central_synced_at: new Date(),
      })
      .returning();

    const [versionRow] = await tx
      .insert(agentVersions)
      .values({
        agent_id: agentRow.id,
        version_number: detail.version_number,
        feature_note: detail.feature_note,
        openclaw_manifest: detail.openclaw_manifest,
        identity_md: detail.identity_md,
        soul_md: detail.soul_md,
        skills: detail.skills,
        trigger_type: detail.trigger_type,
        env_vars_schema: detail.env_vars_schema,
        zip_url: enterpriseZipUrl,
        central_version_id: detail.central_version_id,
      })
      .returning();

    await tx
      .update(agents)
      .set({ current_version_id: versionRow.id, updated_at: new Date() })
      .where(eq(agents.id, agentRow.id));

    await tx.insert(agentMarketplace).values({
      agent_id: agentRow.id,
      agent_version_id: versionRow.id,
    });
  });
}

async function updateVersion(localAgentId: string, c: CentralAgentSummary): Promise<void> {
  const detail = await getVersionDetail(c.central_agent_id, c.current_version_id);
  const zipBytes = await downloadZip(detail.zip_signed_url);
  const s3Key = `marketplace-agents/${c.central_agent_id}/${detail.central_version_id}.zip`;
  const enterpriseZipUrl = await uploadZip(s3Key, zipBytes);

  await db.transaction(async (tx) => {
    const [versionRow] = await tx
      .insert(agentVersions)
      .values({
        agent_id: localAgentId,
        version_number: detail.version_number,
        feature_note: detail.feature_note,
        openclaw_manifest: detail.openclaw_manifest,
        identity_md: detail.identity_md,
        soul_md: detail.soul_md,
        skills: detail.skills,
        trigger_type: detail.trigger_type,
        env_vars_schema: detail.env_vars_schema,
        zip_url: enterpriseZipUrl,
        central_version_id: detail.central_version_id,
      })
      .returning();

    await tx
      .update(agents)
      .set({ current_version_id: versionRow.id, central_synced_at: new Date(), updated_at: new Date() })
      .where(eq(agents.id, localAgentId));

    // Update marketplace listing to point at the new version
    await tx
      .update(agentMarketplace)
      .set({ agent_version_id: versionRow.id, updated_at: new Date() })
      .where(eq(agentMarketplace.agent_id, localAgentId));
  });
}
