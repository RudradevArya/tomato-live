import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globalSetup: "./test/global-setup.ts",
    // These tests share one database and one Redis, so files must not overlap.
    fileParallelism: false,
  },
});
