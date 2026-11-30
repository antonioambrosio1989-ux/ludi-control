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
      "**/ludi-lineup-notifications/**",
      "**/ludi-market/**",
      "**/*.emulator.test.*",
      "**/*.e2e.test.*",
      "**/market.firestore.rules.test.ts",
      "scripts/gallery-maintenance-*.test.mjs",
    ],
  },
});