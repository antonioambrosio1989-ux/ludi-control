import {defineConfig} from "vitest/config";
import {fileURLToPath} from "node:url";
export default defineConfig({resolve:{alias:{"@":fileURLToPath(new URL(".",import.meta.url))}},test:{include:["tests/player-cleanup-lineup-audit.test.ts","tests/player-cleanup-e4.test.ts","tests/player-cleanup-e7.test.ts","tests/player-cleanup-e2.test.ts","tests/player-cleanup-e3.test.ts"],fileParallelism:false}});
