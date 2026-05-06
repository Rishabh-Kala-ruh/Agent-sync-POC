import { eq, sql } from 'drizzle-orm';
import { db } from './db/client';
import { agents, agentVersions, agentMarketplace, tenants } from './db/schema';
import { putZip } from './providers/s3';

// Stand-in users for the POC — there's no real users table here
const MARKETPLACE_BUILDER_ID = 'aaaa1111-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const SUPER_ADMIN_ID         = 'bbbb2222-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

function fakeZipFor(label: string): Buffer {
  const body = `Fake zip artifact\nlabel: ${label}\nbuilt-at: ${new Date().toISOString()}\n${'x'.repeat(2048)}\n`;
  return Buffer.from(body, 'utf8');
}

interface CutVersionInput {
  agentId: string;
  agentName: string;
  versionNumber: string;
  featureNote: string;
}

/**
 * Insert an agent_versions row + upload its zip to central S3.
 * Mirrors what the agent-builder service does in prod when a version is cut.
 */
export async function cutVersion(i: CutVersionInput): Promise<{ versionId: string; storageKey: string }> {
  const [row] = await db
    .insert(agentVersions)
    .values({
      agent_id: i.agentId,
      version_number: i.versionNumber,
      feature_note: i.featureNote,
      openclaw_manifest: { name: i.agentName, version: i.versionNumber },
      identity_md: `# ${i.agentName}\n\nVersion ${i.versionNumber} identity content.`,
      soul_md: `# Soul\n\nv${i.versionNumber} soul content.`,
      skills: ['skill-1', 'skill-2'],
      trigger_type: 'manual',
      env_vars_schema: { OPENAI_API_KEY: { required: true } },
      zip_storage_key: 'pending',
    })
    .returning();

  const storageKey = `${i.agentId}/${row.id}.zip`;
  await putZip(storageKey, fakeZipFor(`${i.agentName} v${i.versionNumber}`));

  await db
    .update(agentVersions)
    .set({ zip_storage_key: storageKey })
    .where(eq(agentVersions.id, row.id));

  return { versionId: row.id, storageKey };
}

/**
 * Idempotent seed. Runs only against an empty agents table.
 * Walks an agent through the full lifecycle:
 *   1. Builder creates the agent (status=draft)
 *   2. Builder submits → super admin approves (status=published, visibility=public)
 *   3. agent_marketplace row created pinned to the approved version
 */
export async function seedIfEmpty(): Promise<void> {
  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, 'ecc')).limit(1);
  if (!tenant) {
    await db.insert(tenants).values({
      id: 'ecc',
      name: 'ECC Enterprise',
      api_key_hash: 'poc-plain-shared-secret',
    });
  }

  const [existing] = await db.select({ count: sql<number>`count(*)::int` }).from(agents);
  if ((existing?.count ?? 0) > 0) {
    console.log(`[central] DB already seeded (${existing.count} agents) — skipping seed`);
    return;
  }

  console.log('[central] seeding initial marketplace…');

  await seedAgent({
    id: '11111111-1111-1111-1111-111111111111',
    name: 'Agent A',
    description: 'A demo agent that does A things',
    avatar: 'https://placehold.co/64x64?text=A',
    category: 'productivity',
    tags: ['demo', 'a'],
    githubUrl: 'https://github.com/ruh/agent-a',
  });

  await seedAgent({
    id: '22222222-2222-2222-2222-222222222222',
    name: 'Agent B',
    description: 'A demo agent that does B things',
    avatar: 'https://placehold.co/64x64?text=B',
    category: 'support',
    tags: ['demo', 'b'],
    githubUrl: 'https://github.com/ruh/agent-b',
  });

  console.log('[central] seeded 2 agents (Agent A v1.0.0, Agent B v1.0.0) — published, listed on marketplace');
}

async function seedAgent(i: {
  id: string; name: string; description: string; avatar: string; category: string; tags: string[]; githubUrl: string;
}) {
  // 1. Builder creates the agent (draft → eventually published)
  const [agent] = await db
    .insert(agents)
    .values({
      id: i.id,
      name: i.name,
      description: i.description,
      avatar: i.avatar,
      category: i.category,
      tags: i.tags,
      owner_id: MARKETPLACE_BUILDER_ID,
      github_repo_url: i.githubUrl,
      // Skipping draft state in seed — POC starts agents already published
      status: 'published',
      visibility: 'public',
    })
    .returning();

  // 2. Cut v1.0.0
  const v1 = await cutVersion({
    agentId: agent.id,
    agentName: agent.name,
    versionNumber: '1.0.0',
    featureNote: 'Initial release',
  });
  await db.update(agents).set({ current_version_id: v1.versionId }).where(eq(agents.id, agent.id));

  // 3. Super admin approval → marketplace listing pinned to v1.0.0
  await db.insert(agentMarketplace).values({
    agent_id: agent.id,
    agent_version_id: v1.versionId,
    approved_by: SUPER_ADMIN_ID,
  });
}
