import { createApp } from "./app.js";
import { config } from "./config.js";
import { migrate } from "./db/migrate.js";
import { defaultWorkerDeps, SendWorker } from "./send/worker.js";
import { sendsPaused } from "./tools/admin.js";
import { manager } from "./whatsapp/manager.js";

await migrate();
await manager.startAll();
new SendWorker(defaultWorkerDeps((id) => manager.sendableSocket(id), sendsPaused)).start();
createApp(config.authToken).listen(config.port, () =>
  console.log(`wa-mcp listening on :${config.port}`),
);
