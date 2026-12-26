import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
if (process.env.GCLOUD_PROJECT!=="demo-ludi-penalties-m03d3a" || process.env.GOOGLE_CLOUD_PROJECT!=="demo-ludi-penalties-m03d3a" ||
    process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:18680" || process.env.LUDI_M03D3A_ISOLATED!=="1")
  throw Error("M03D3A: solo emulatore demo isolato.");
export default defineConfig({resolve:{alias:{"@":fileURLToPath(new URL(".",import.meta.url))}},test:{include:["tests/ludi-penalty-standings-m03d3a.emulator.test.ts"],environment:"node",
  fileParallelism:false,maxWorkers:1,testTimeout:60000,hookTimeout:60000}});
