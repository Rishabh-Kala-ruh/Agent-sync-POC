import type { Config } from 'drizzle-kit';

export default {
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env.CENTRAL_DATABASE_URL ?? 'postgres://central:central@localhost:5434/central',
  },
} satisfies Config;
