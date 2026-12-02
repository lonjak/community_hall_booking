import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { config } from "../config.js";
import { pool } from "./pool.js";

const MIGRATION_LOCK = 727_001; // arbitrary app-wide advisory lock id

/**
 * Apply pending migrations in order, each in its own transaction.
 * Uses one dedicated direct connection (not the pool) so BEGIN/COMMIT and the advisory lock
 * share a session, and so a pooler cannot split them. The lock stops two instances migrating at once.
 */
export async function migrate(dir = join(process.cwd(), "migrations")) {
  const url = config.migrationDatabaseUrl;
  const client = new pg.Client({
    connectionString: url,
    ssl: url.includes("sslmode=disable") ? false : { rejectUnauthorized: true },
  });
  await client.connect();
  try {
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK]);
    await client.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, at TIMESTAMPTZ NOT NULL DEFAULT now())",
    );
    for (const f of readdirSync(dir)
      .filter((f) => f.endsWith(".sql"))
      .sort()) {
      const done = await client.query("SELECT 1 FROM schema_migrations WHERE name=$1", [f]);
      if (done.rowCount) continue;
      await client.query("BEGIN");
      try {
        await client.query(readFileSync(join(dir, f), "utf8"));
        await client.query("INSERT INTO schema_migrations(name) VALUES($1)", [f]);
        await client.query("COMMIT");
        console.log(`applied ${f}`);
      } catch (e) {
        await client.query("ROLLBACK");
        throw e;
      }
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK]).catch(() => {});
    await client.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  migrate().then(() => pool.end());
}
