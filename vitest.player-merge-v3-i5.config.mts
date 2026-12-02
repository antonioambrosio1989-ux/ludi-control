import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url)) } },
  test: { include: ["tests/player-merge-v3-i5.emulator.test.ts"], environment: "node", testTimeout: 180000, hookTimeout: 30000, maxWorkers: 1, fileParallelism: false },
});
