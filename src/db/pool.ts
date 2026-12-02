import pg from "pg";
import { config } from "../config.js";

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  max: 5,
  ssl: config.databaseUrl.includes("sslmode=disable") ? false : { rejectUnauthorized: true },
});

// An idle client can be dropped (e.g. Neon suspending its compute). Without a handler this
// 'error' event would crash the process; the pool discards the client and reconnects on demand.
pool.on("error", (err) => console.warn("pg pool: idle client error:", err.message));
