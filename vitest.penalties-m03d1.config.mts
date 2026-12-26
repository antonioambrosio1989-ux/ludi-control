import { defineConfig } from "vitest/config";
if (process.env.GCLOUD_PROJECT!=="demo-ludi-penalties-m03d1" || process.env.GOOGLE_CLOUD_PROJECT!=="demo-ludi-penalties-m03d1" ||
    process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:18680" || process.env.LUDI_M03D1_ISOLATED!=="1")
  throw Error("M03D1: solo emulatore demo isolato.");
export default defineConfig({test:{include:["tests/ludi-official-penalties-m03d1.emulator.test.ts"],environment:"node",
  fileParallelism:false,maxWorkers:1,testTimeout:60000,hookTimeout:60000}});
