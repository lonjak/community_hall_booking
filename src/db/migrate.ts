import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pool } from "./pool.js";

export async function migrate(dir = join(process.cwd(), "migrations")) {
  await pool.query(
    "CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, at TIMESTAMPTZ NOT NULL DEFAULT now())",
  );
  for (const f of readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort()) {
    const done = await pool.query("SELECT 1 FROM schema_migrations WHERE name=$1", [f]);
    if (done.rowCount) continue;
    await pool.query("BEGIN");
    try {
      await pool.query(readFileSync(join(dir, f), "utf8"));
      await pool.query("INSERT INTO schema_migrations(name) VALUES($1)", [f]);
      await pool.query("COMMIT");
      console.log(`applied ${f}`);
    } catch (e) {
      await pool.query("ROLLBACK");
      throw e;
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  migrate().then(() => pool.end());
}
