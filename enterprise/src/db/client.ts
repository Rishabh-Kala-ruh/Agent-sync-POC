import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';

const url = process.env.ENTERPRISE_DATABASE_URL ?? 'postgres://enterprise:enterprise@localhost:5433/enterprise';

const client = postgres(url, { max: 5 });
export const db = drizzle(client, { schema });
export type DB = typeof db;
