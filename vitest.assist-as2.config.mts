import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
if (process.env.GCLOUD_PROJECT !== "demo-ludi-assist-as2" ||
    process.env.GOOGLE_CLOUD_PROJECT !== "demo-ludi-assist-as2" ||
    process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:18580" ||
    process.env.FIREBASE_AUTH_EMULATOR_HOST !== "127.0.0.1:18590" ||
    process.env.LUDI_AS2_ISOLATED !== "1") throw Error("AS2: solo emulatore demo isolato.");
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url)) } },
  test: { include: ["tests/ludi-quick-assists-as2.emulator.test.ts"], environment: "node",
    fileParallelism: false, maxWorkers: 1, testTimeout: 60000, hookTimeout: 60000 },
});
