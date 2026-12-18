import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    include: ["tests/player-cleanup-e4.emulator.test.ts"],
    fileParallelism: false,
    testTimeout: 120000,
    hookTimeout: 120000,
  },
});
