import pg from 'pg';
const { Pool } = pg;
export const pool = new Pool({ connectionString: process.env.DATABASE_URL ?? 'postgres://eve:eve@localhost:5432/eve_market' });
export async function query<T extends pg.QueryResultRow = any>(text: string, params: unknown[] = []) { return pool.query<T>(text, params); }
