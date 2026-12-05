import { describe, expect, it } from "vitest";
import { hasCompleteServingHistory as complete } from "../src/services/discipline/communicationHistory";
import { finalStageDemoApiEnabled } from "../src/services/final-stage/finalStageRosterEnvironment";
import { communicationDemoApiEnabled } from "../src/services/discipline/communicationDemoEnvironment";
const fs = new Set(["fs1", "fs2"]);
describe("R4.7C serving history", () => {
  it("accepts legacy regular matchweeks", () => expect(complete(1, [], [10], fs)).toBe(true));
  it("does not double count overlapping regular evidence", () => expect(complete(1, ["rs1"], [10], fs)).toBe(true));
  it("counts final stage separately", () => expect(complete(2, ["fs1"], [10], fs)).toBe(true));
  it("preserves mixed history across several FS matches", () => expect(complete(3, ["rs1", "fs1", "fs2"], [10], fs)).toBe(true));
  it("rejects missing evidence", () => expect(complete(3, ["fs1"], [10], fs)).toBe(false));
  it("rejects duplicate IDs", () => expect(complete(2, ["fs1", "fs1"], [], fs)).toBe(false));
  it("rejects ambiguous regular overlap", () => expect(complete(3, ["rs1", "rs2"], [10], fs)).toBe(false));
  it("rejects production even with demo flags", () => {
    const env = { NODE_ENV: "production" as const, GCLOUD_PROJECT: "demo-ludi-player-merge-v3", GOOGLE_CLOUD_PROJECT: "demo-ludi-player-merge-v3", FIREBASE_ADMIN_PROJECT_ID: "demo-ludi-player-merge-v3", LUDI_PLAYER_MERGE_ENABLED: "true", LUDI_PLAYER_MERGE_V3_DEMO: "true", FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099" };
    expect(finalStageDemoApiEnabled(env)).toBe(false);
    expect(communicationDemoApiEnabled(env)).toBe(false);
  });
});
