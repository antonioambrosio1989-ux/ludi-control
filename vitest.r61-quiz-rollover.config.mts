import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url)) } },
  test: { include: ["tests/r61-quiz-rollover*.emulator.test.ts"], environment: "node", testTimeout: 60000, hookTimeout: 60000, maxWorkers: 1, fileParallelism: false },
});
