import { createApp } from "./app.js";
import { config } from "./config.js";
import { migrate } from "./db/migrate.js";
import { manager } from "./whatsapp/manager.js";

await migrate();
await manager.startAll();
createApp(config.authToken).listen(config.port, () =>
  console.log(`wa-mcp listening on :${config.port}`),
);
