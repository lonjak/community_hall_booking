import pg from "pg";
import { config } from "../config.js";

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  max: 5,
  ssl: config.databaseUrl.includes("sslmode=disable") ? false : { rejectUnauthorized: true },
});
