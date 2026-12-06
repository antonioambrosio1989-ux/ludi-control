import { defineConfig, configDefaults } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL(".", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    exclude: [
      ...configDefaults.exclude,
      "**/*.firestore.rules.test.*",
      "scripts/player-merge-v3-d2a-rules.test.mjs",
      "**/.ludi-backups/**",
      "**/tests/e2e/**",
      "**/ludi-lineup-notifications/**",
      "**/ludi-market/**",
      "**/*.emulator.test.*",
      "**/*.e2e.test.*",
      "**/market.firestore.rules.test.ts",
      "scripts/gallery-maintenance-*.test.mjs",
    ],
  },
});