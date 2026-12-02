import { pool } from "../../src/db/pool.js";
import { migrate } from "../../src/db/migrate.js";

export const hasDb = !!process.env.TEST_DATABASE_URL;

/** Wipe and re-migrate. Refuses to touch any database whose name does not contain "test". */
export async function resetDb() {
  const url = process.env.TEST_DATABASE_URL ?? "";
  if (!/\/[^/?]*test[^/?]*(\?|$)/i.test(url)) {
    throw new Error("Refusing to reset a database whose name does not contain 'test'");
  }
  await pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await migrate();
}
