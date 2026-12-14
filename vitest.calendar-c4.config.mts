import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
const project = "demo-ludi-calendar-c4";
if (process.env.LUDI_C4_ISOLATED !== "1" || process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:18480" ||
    process.env.FIREBASE_AUTH_EMULATOR_HOST !== "127.0.0.1:18490" || process.env.GCLOUD_PROJECT !== project ||
    process.env.FIREBASE_ADMIN_PROJECT_ID !== project || process.env.GOOGLE_CLOUD_PROJECT !== project ||
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID !== project || process.env.NODE_ENV !== "test") {
  throw new Error("C4: only the dedicated local demo emulator is accepted.");
}
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url)) } },
  test: { include: ["tests/ludi-calendar-c4.emulator.test.ts"], environment: "node", pool: "forks", maxWorkers: 1,
    fileParallelism: false, testTimeout: 120000, hookTimeout: 60000 },
});
