import pg from "pg";
import { readFile } from "node:fs/promises";
export const db = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 20,
  idleTimeoutMillis: 30000,
});
export type Client = pg.PoolClient;
export async function transaction<T>(fn: (c: Client) => Promise<T>) {
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const r = await fn(c);
    await c.query("COMMIT");
    return r;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}
export async function migrate() {
  const schema = await readFile(
    new URL("./schema.sql", import.meta.url),
    "utf8",
  );
  await transaction(async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(841932)");
    await c.query(schema);
  });
}
