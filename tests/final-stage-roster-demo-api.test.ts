import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { handleFinalStageDemoApi } from "../src/services/final-stage/finalStageRosterDemoApi";
const env: NodeJS.ProcessEnv = {
  NODE_ENV: "test", GCLOUD_PROJECT: "demo-ludi-player-merge-v3",
  FIREBASE_ADMIN_PROJECT_ID: "demo-ludi-player-merge-v3", LUDI_PLAYER_MERGE_ENABLED: "true",
  LUDI_PLAYER_MERGE_V3_DEMO: "true", FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
  FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
};
const deps = () => ({ authorize: vi.fn(async () => ({ uid: "demo-admin" })),
  write: vi.fn(async (input: unknown) => ({ created: 1, input })),
  edit: vi.fn(async (input: unknown) => ({ updated: 1, input })) });
const request = (body: unknown) => new NextRequest("http://localhost/api/admin/final-stage-roster", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});
const payload = { seasonId: "r44fs-season", players: [] };
describe("Final Stage demo API boundary", () => {
  it("rejects production before authorization or writes", async () => {
    const d = deps();
    expect((await handleFinalStageDemoApi(request({}), { ...env, NODE_ENV: "production" }, d)).status).toBe(404);
    expect(d.authorize).not.toHaveBeenCalled(); expect(d.write).not.toHaveBeenCalled();
  });
  it.each([ ["UNAUTHORIZED", 401], ["FORBIDDEN", 403] ] as const)("rejects %s", async (code, status) => {
    const d = deps(); d.authorize.mockRejectedValueOnce(new Error(code));
    expect((await handleFinalStageDemoApi(request({ action: "import", payload }), env, d)).status).toBe(status);
    expect(d.write).not.toHaveBeenCalled(); expect(d.edit).not.toHaveBeenCalled();
  });
  it("rejects replacement without team", async () => {
    const d = deps(); expect((await handleFinalStageDemoApi(request({ action: "replace", payload }), env, d)).status).toBe(400);
    expect(d.write).not.toHaveBeenCalled();
  });
  it("dispatches import and replacement", async () => {
    const d = deps();
    expect((await handleFinalStageDemoApi(request({ action: "import", payload }), env, d)).status).toBe(200);
    const replacement = { ...payload, replaceTeamId: "r44fs-team" };
    expect((await handleFinalStageDemoApi(request({ action: "replace", payload: replacement }), env, d)).status).toBe(200);
    expect(d.write.mock.calls).toEqual([[payload], [replacement]]);
  });
  it("rejects edits missing expected identity", async () => {
    const d = deps(); expect((await handleFinalStageDemoApi(request({ action: "remove", payload }), env, d)).status).toBe(400);
    expect(d.edit).not.toHaveBeenCalled();
  });
  it("dispatches edit and remove without trusting nested action", async () => {
    const d = deps(); const row = { seasonId: "r44fs-season", finalStagePlayerId: "registration", expectedPlayerId: "r44fs-player" };
    for (const action of ["update", "remove"]) {
      expect((await handleFinalStageDemoApi(request({ action, payload: { ...row, action: "other" } }), env, d)).status).toBe(200);
      expect(d.edit).toHaveBeenLastCalledWith({ ...row, action });
    }
  });
  it("maps stale identity to conflict", async () => {
    const d = deps(); d.edit.mockRejectedValueOnce(new Error("FINAL_STAGE_STALE_IDENTITY"));
    const row = { seasonId: "r44fs-season", finalStagePlayerId: "registration", expectedPlayerId: "r44fs-player" };
    expect((await handleFinalStageDemoApi(request({ action: "remove", payload: row }), env, d)).status).toBe(409);
  });
  it("rejects oversized body before dispatch", async () => {
    const d = deps(); expect((await handleFinalStageDemoApi(request({ action: "import", payload, padding: "x".repeat(270000) }), env, d)).status).toBe(413);
    expect(d.write).not.toHaveBeenCalled();
  });
});
