import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';

const url = process.env.CENTRAL_DATABASE_URL ?? 'postgres://central:central@localhost:5434/central';

const client = postgres(url, { max: 5 });
export const db = drizzle(client, { schema });
export type DB = typeof db;
