import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    setupFiles: ["test/setup.ts"],
    // DB tests share one database, so run files one at a time.
    fileParallelism: false,
  },
});
