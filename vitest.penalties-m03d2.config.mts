import { defineConfig } from "vitest/config";
if (process.env.GCLOUD_PROJECT!=="demo-ludi-penalties-m03d2" || process.env.GOOGLE_CLOUD_PROJECT!=="demo-ludi-penalties-m03d2" ||
    process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:18680" || process.env.LUDI_M03D2_ISOLATED!=="1")
  throw Error("M03D2: solo emulatore demo isolato.");
export default defineConfig({test:{include:["tests/ludi-penalty-admin-m03d2.emulator.test.ts"],environment:"node",
  fileParallelism:false,maxWorkers:1,testTimeout:60000,hookTimeout:60000}});
