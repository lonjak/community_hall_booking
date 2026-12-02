function req(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required env var ${name}`);
  return v;
}

export const config = {
  port: Number(process.env.PORT ?? 8080),
  databaseUrl: req("DATABASE_URL"),
  authToken: req("MCP_AUTH_TOKEN"),
  logLevel: process.env.LOG_LEVEL ?? "info",
};
