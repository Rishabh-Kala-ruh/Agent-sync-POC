import { pgTable, uuid, text, timestamp, jsonb, integer, pgEnum, uniqueIndex } from 'drizzle-orm/pg-core';

/**
 * Central B2C marketplace schema — matches the production agent lifecycle:
 *   agents              — mutable working copy
 *   agent_versions      — append-only immutable snapshots
 *   agent_marketplace   — listing rows (created on super-admin approval)
 *
 * The enterprise sync queries the marketplace listings, not the working copy
 * directly, so a creator's draft edits never leak to enterprises.
 */

export const agentStatus = pgEnum('agent_status', [
  'draft',
  'deployed',
  'pending_review',
  'published',
  'changes_requested',
]);

export const agentVisibility = pgEnum('agent_visibility', [
  'private',
  'org',
  'public',
]);

export const purchaseRequestStatus = pgEnum('purchase_request_status', [
  'pending',
  'approved',
  'rejected',
]);

export const agents = pgTable('agents', {
  id: uuid('id').primaryKey().defaultRandom(),

  // Display metadata
  name: text('name').notNull(),
  description: text('description').notNull(),
  avatar: text('avatar').notNull(),
  category: text('category').notNull(),
  tags: jsonb('tags').$type<string[]>().notNull().default([]),

  // Ownership (in prod these reference the central users/orgs tables)
  owner_id: uuid('owner_id'),
  organization_id: uuid('organization_id'),

  // GitHub repo backing the agent
  github_repo_url: text('github_repo_url'),

  // Versioning — points at the active snapshot in agent_versions
  current_version_id: uuid('current_version_id'),

  // Lifecycle
  status: agentStatus('status').notNull().default('draft'),
  visibility: agentVisibility('visibility').notNull().default('private'),

  // Counters (informational only in POC)
  use_count: integer('use_count').notNull().default(0),
  deployment_count: integer('deployment_count').notNull().default(0),

  // Audit
  created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updated_at: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deleted_at: timestamp('deleted_at', { withTimezone: true }),
});

export const agentVersions = pgTable('agent_versions', {
  id: uuid('id').primaryKey().defaultRandom(),
  agent_id: uuid('agent_id').notNull().references(() => agents.id),

  version_number: text('version_number').notNull(),
  feature_note: text('feature_note'),

  // Frozen snapshot of the manifest fields
  openclaw_manifest: jsonb('openclaw_manifest').$type<Record<string, unknown>>().notNull(),
  identity_md: text('identity_md').notNull(),
  soul_md: text('soul_md').notNull(),
  skills: jsonb('skills').$type<string[]>().notNull(),
  trigger_type: text('trigger_type').notNull(),
  env_vars_schema: jsonb('env_vars_schema').$type<Record<string, unknown>>().notNull(),

  // Pinned zip in central S3 — never replaced
  zip_storage_key: text('zip_storage_key').notNull(),

  published_at: timestamp('published_at', { withTimezone: true }).notNull().defaultNow(),
  created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * One row per published, super-admin-approved agent.
 * Listings are pinned to a specific agent_version_id (not the live working copy)
 * so iterating on the agent doesn't break downstream consumers.
 */
export const agentMarketplace = pgTable('agent_marketplace', {
  id: uuid('id').primaryKey().defaultRandom(),
  agent_id: uuid('agent_id').notNull().references(() => agents.id),
  agent_version_id: uuid('agent_version_id').notNull().references(() => agentVersions.id),
  approved_by: uuid('approved_by'),
  approved_at: timestamp('approved_at', { withTimezone: true }).notNull().defaultNow(),
  created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updated_at: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deleted_at: timestamp('deleted_at', { withTimezone: true }),
});

export const tenants = pgTable('tenants', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  api_key_hash: text('api_key_hash').notNull(),
  status: text('status').notNull().default('active'),
  created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const agentPurchaseRequests = pgTable('agent_purchase_requests', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenant_id: text('tenant_id').notNull().references(() => tenants.id),
  central_agent_id: uuid('central_agent_id').notNull().references(() => agents.id),
  requested_by_email: text('requested_by_email').notNull(),
  status: purchaseRequestStatus('status').notNull().default('pending'),
  approved_at: timestamp('approved_at', { withTimezone: true }),
  rejected_at: timestamp('rejected_at', { withTimezone: true }),
  created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const entitlements = pgTable('entitlements', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenant_id: text('tenant_id').notNull().references(() => tenants.id),
  central_agent_id: uuid('central_agent_id').notNull().references(() => agents.id),
  issued_at: timestamp('issued_at', { withTimezone: true }).notNull(),
  expires_at: timestamp('expires_at', { withTimezone: true }).notNull(),
  revoked_at: timestamp('revoked_at', { withTimezone: true }),
  key_version: integer('key_version').notNull().default(1),
  signature: text('signature').notNull(),
  source_request_id: uuid('source_request_id').references(() => agentPurchaseRequests.id),
  created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('uq_entitlements_tenant_agent').on(table.tenant_id, table.central_agent_id),
]);

export type AgentRow = typeof agents.$inferSelect;
export type AgentVersionRow = typeof agentVersions.$inferSelect;
export type AgentMarketplaceRow = typeof agentMarketplace.$inferSelect;
export type EntitlementRow = typeof entitlements.$inferSelect;
