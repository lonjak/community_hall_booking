function req(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required env var ${name}`);
  return v;
}

export const config = {
  port: Number(process.env.PORT ?? 8080),
  // Pooled URL (Neon "-pooler" host): normal app traffic.
  databaseUrl: req("DATABASE_URL"),
  // Direct URL: schema migrations need a real session, which a pooler may not give. Optional;
  // falls back to databaseUrl (e.g. local Postgres or a non-Neon database).
  migrationDatabaseUrl: process.env.DATABASE_URL_UNPOOLED || req("DATABASE_URL"),
  authToken: req("MCP_AUTH_TOKEN"),
  logLevel: process.env.LOG_LEVEL ?? "info",
};
