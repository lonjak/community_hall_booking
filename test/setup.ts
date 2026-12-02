// Config reads env at import time. DB tests only run when TEST_DATABASE_URL is set.
process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? "postgres://localhost:1/none?sslmode=disable";
process.env.MCP_AUTH_TOKEN ??= "test-token-0123456789";
process.env.LOG_LEVEL = "silent";
delete process.env.DATABASE_URL_UNPOOLED; // never let tests migrate a real database
