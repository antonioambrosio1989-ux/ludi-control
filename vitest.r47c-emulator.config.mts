import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url)) } },
  test: { include: ["tests/final-stage-roster-api.emulator.test.ts", "tests/communication-api.emulator.test.ts", "tests/communication-write-demo.emulator.test.ts"], environment: "node", testTimeout: 60000, hookTimeout: 30000, maxWorkers: 1, fileParallelism: false },
});
