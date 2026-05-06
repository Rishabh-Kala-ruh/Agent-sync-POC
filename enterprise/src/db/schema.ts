import { pgTable, uuid, text, timestamp, jsonb, pgEnum } from 'drizzle-orm/pg-core';

export const schedulerOutcome = pgEnum('scheduler_outcome', ['success', 'partial', 'failed']);

/**
 * Minimal version of the prod `agents` table — only the columns the POC needs.
 * Fields prefixed with `central_` are the additions called for in the design doc.
 */
export const agents = pgTable('agents', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  description: text('description').notNull(),
  avatar: text('avatar').notNull(),
  category: text('category').notNull(),
  tags: jsonb('tags').$type<string[]>().notNull().default([]),
  visibility: text('visibility').notNull().default('public'),

  current_version_id: uuid('current_version_id'),

  // central provenance
  central_agent_id: uuid('central_agent_id').unique(),
  central_synced_at: timestamp('central_synced_at', { withTimezone: true }),

  created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updated_at: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deleted_at: timestamp('deleted_at', { withTimezone: true }),
});

export const agentVersions = pgTable('agent_versions', {
  id: uuid('id').primaryKey().defaultRandom(),
  agent_id: uuid('agent_id').notNull().references(() => agents.id),
  version_number: text('version_number').notNull(),
  feature_note: text('feature_note'),

  openclaw_manifest: jsonb('openclaw_manifest').$type<Record<string, unknown>>().notNull(),
  identity_md: text('identity_md').notNull(),
  soul_md: text('soul_md').notNull(),
  skills: jsonb('skills').$type<string[]>().notNull(),
  trigger_type: text('trigger_type').notNull(),
  env_vars_schema: jsonb('env_vars_schema').$type<Record<string, unknown>>().notNull(),

  zip_url: text('zip_url').notNull(), // enterprise S3 URL — never central

  // central provenance
  central_version_id: uuid('central_version_id').unique(),

  created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const agentMarketplace = pgTable('agent_marketplace', {
  id: uuid('id').primaryKey().defaultRandom(),
  agent_id: uuid('agent_id').notNull().references(() => agents.id),
  agent_version_id: uuid('agent_version_id').notNull().references(() => agentVersions.id),
  created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updated_at: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deleted_at: timestamp('deleted_at', { withTimezone: true }),
});

export const schedulerRuns = pgTable('scheduler_runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  job_name: text('job_name').notNull(),
  started_at: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  finished_at: timestamp('finished_at', { withTimezone: true }),
  outcome: schedulerOutcome('outcome'),
  error: text('error'),
  stats: jsonb('stats').$type<{ agents_added: number; versions_added: number; errors: number }>(),
});

export type AgentRow = typeof agents.$inferSelect;
export type AgentInsert = typeof agents.$inferInsert;
export type AgentVersionRow = typeof agentVersions.$inferSelect;
export type AgentVersionInsert = typeof agentVersions.$inferInsert;
