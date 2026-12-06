import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

const profiles = {
  "player-deletion": {
    include: [
      "tests/player-deletion-backup.emulator.test.ts",
      "tests/player-deletion-diagnostic.emulator.test.ts",
    ],
    testTimeout: 60000, hookTimeout: 60000,
  },
  "final-stage-cutover": {
    include: ["tests/final-stage-roster-cutover.emulator.test.ts"],
    testTimeout: 60000, hookTimeout: 60000,
  },
  "final-stage-demo": {
    include: ["tests/final-stage-roster-demo.emulator.test.ts"],
    testTimeout: 60000, hookTimeout: 60000,
  },
  "merge-experimental": {
    include: ["tests/player-merge-v3-experimental.emulator.test.ts"],
    testTimeout: 180000, hookTimeout: 60000,
  },
  "merge-scale": {
    include: ["tests/player-merge-v3-scale-experimental.emulator.test.ts"],
    testTimeout: 180000, hookTimeout: 60000,
  },
  "shadow-equivalence": {
    include: ["tests/player-merge-v3-shadow-equivalence.emulator.test.ts"],
    testTimeout: 180000, hookTimeout: 60000,
  },
  lineups: {
    include: ["tests/lineups.admin.emulator.test.ts"],
    testTimeout: 15000, hookTimeout: 20000,
  },
  market: {
    include: ["tests/market.registry.api.e2e.test.ts"],
    testTimeout: 25000, hookTimeout: 45000,
  },
  roster: {
    include: ["tests/roster.membership.emulator.test.ts"],
    testTimeout: 20000, hookTimeout: 30000,
  },
  report: {
    include: ["tests/player-merge-v3-d2c3-report.emulator.test.ts"],
    testTimeout: 60000, hookTimeout: 30000,
  },
  communications: {
    include: [
      "tests/final-stage-roster-api.emulator.test.ts",
      "tests/communication-api.emulator.test.ts",
      "tests/communication-write-demo.emulator.test.ts",
    ],
    testTimeout: 60000, hookTimeout: 30000,
  },
  quiz: {
    include: [
      "tests/r61-quiz-rollover.emulator.test.ts",
      "tests/r61-quiz-rollover-attempts.emulator.test.ts",
    ],
    testTimeout: 60000, hookTimeout: 60000,
  },
  "quiz-merge": {
    include: [
      "tests/r61-quiz-rollover-merge.emulator.test.ts",
      "tests/r61-quiz-rollover-reset.emulator.test.ts",
    ],
    testTimeout: 60000, hookTimeout: 60000,
  },
  withdrawal: {
    include: [
      "tests/withdrawal.*.emulator.test.ts",
    ],
    testTimeout: 30000, hookTimeout: 30000,
  },
  merge: {
    include: ["tests/player-merge-v3.emulator.test.ts"],
    testTimeout: 60000, hookTimeout: 30000,
  },
  shadow: {
    include: ["tests/player-merge-v3-i5.emulator.test.ts"],
    testTimeout: 180000, hookTimeout: 30000,
  },
  "operational-rules": {
    include: [
      "tests/communication-cutover.firestore.rules.test.ts",
      "tests/mvp-freeze.firestore.rules.test.ts",
    ],
    testTimeout: 30000, hookTimeout: 30000,
  },
};

const profile = process.env.LUDI_TEST_PROFILE ?? "";

if (!Object.prototype.hasOwnProperty.call(profiles, profile)) {
  throw new Error("Specificare un LUDI_TEST_PROFILE valido.");
}

const host = process.env.FIRESTORE_EMULATOR_HOST ?? "";
const project = process.env.GCLOUD_PROJECT ?? "";

if (
  !/^(127\.0\.0\.1|localhost):\d+$/.test(host) ||
  !project.startsWith("demo-") ||
  (process.env.GOOGLE_CLOUD_PROJECT &&
    process.env.GOOGLE_CLOUD_PROJECT !== project)
) {
  throw new Error("Richiesti emulatore locale e progetto demo.");
}

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL(".", import.meta.url)) },
  },
  test: {
    ...profiles[profile as keyof typeof profiles],
    environment: "node",
    pool: "forks",
    maxWorkers: 1,
    fileParallelism: false,
  },
});