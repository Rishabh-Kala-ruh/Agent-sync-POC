import type { Config } from 'drizzle-kit';

export default {
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env.ENTERPRISE_DATABASE_URL ?? 'postgres://enterprise:enterprise@localhost:5433/enterprise',
  },
} satisfies Config;
