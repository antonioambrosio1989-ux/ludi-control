import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Firestore } from "firebase-admin/firestore";
import type { App } from "firebase-admin/app";
import type { NextRequest } from "next/server";
import { acquirePlayerMergeLock, releasePlayerMergeLock } from "@/src/services/player/playerMergeLock";

// Actual reset API and service, actual merge mutex and recursive deletes.
// Only the administrator authentication boundary is mocked.
const projectId = "demo-ludi-player-merge-v3";
let db: Firestore;
let app: App;
let post: typeof import("@/app/api/admin/games/[gameId]/reset/route").POST;
const mocks = vi.hoisted(() => ({ admin: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/src/lib/firebaseAdmin", () => ({ get adminDb() { return db; } }));
vi.mock("@/src/lib/requireAdminApi", () => ({ requireAdminApi: mocks.admin }));

beforeAll(async () => {
  if (process.env.GCLOUD_PROJECT !== projectId || process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:8188") throw new Error("EMULATORE MERGE DEMO OBBLIGATORIO");
  vi.stubEnv("LUDI_PLAYER_MERGE_ENABLED", "true");
  vi.stubEnv("LUDI_PLAYER_MERGE_V3_DEMO", "true");
  const { initializeApp } = await import("firebase-admin/app");
  const { getFirestore } = await import("firebase-admin/firestore");
  app = initializeApp({ projectId }, "r61-games-reset");
  db = getFirestore(app, "default");
  post = (await import("@/app/api/admin/games/[gameId]/reset/route")).POST;
});
afterAll(async () => {
  vi.unstubAllEnvs();
  if (db) await db.terminate();
  if (app) await (await import("firebase-admin/app")).deleteApp(app);
});
beforeEach(async () => {
  // The exact emulator/project safety check runs before this code.
  for (const name of ["playerMergeAutomationLocks", "playerMergeLocks", "gamesGames", "gamesVotingPolls", "gamesBuildXiSubmissions"]) await db.recursiveDelete(db.collection(name));
  mocks.admin.mockReset().mockResolvedValue("admin");
  await Promise.all([
    db.doc("gamesGames/vote").set({ gameType: "votazioni" }),
    db.doc("gamesVotingPolls/poll").set({ gameId: "vote" }),
    db.doc("gamesVotingPolls/poll/options/entry").set({ playerId: "player" }),
    db.doc("gamesVotingPolls/other").set({ gameId: "other" }),
    db.doc("gamesBuildXiSubmissions/poll_user").set({ gameId: "vote", votingId: "poll" }),
    db.doc("gamesBuildXiSubmissions/other_user").set({ gameId: "other", votingId: "other" }),
  ]);
});
function call(gameId = "vote") {
  return post(new Request(`http://localhost/api/admin/games/${gameId}/reset`, { method: "POST" }) as NextRequest, { params: Promise.resolve({ gameId }) });
}
async function assertUntouched() {
  expect((await db.doc("gamesVotingPolls/poll").get()).exists).toBe(true);
  expect((await db.doc("gamesVotingPolls/poll/options/entry").get()).exists).toBe(true);
  expect((await db.doc("gamesBuildXiSubmissions/poll_user").get()).exists).toBe(true);
  expect((await db.collection("playerMergeAutomationLocks").get()).empty).toBe(true);
}
describe("R6.1A.4 real administrative Games reset", () => {
  it("rejects unauthorized calls before taking a lease or deleting any document", async () => {
    mocks.admin.mockRejectedValueOnce(new Error("UNAUTHORIZED"));
    expect((await call()).status).toBe(403);
    await assertUntouched();
  });
  it("returns 409 while the actual merge mutex is owned, then permits the requested reset only", async () => {
    const token = await acquirePlayerMergeLock(db, "apply");
    try {
      expect((await call()).status).toBe(409);
      await assertUntouched();
    } finally { await releasePlayerMergeLock(db, token); }
    const response = await call();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true, result: { gameId: "vote", kind: "voting", deletedDocuments: 2 } });
    expect((await db.doc("gamesVotingPolls/poll/options/entry").get()).exists).toBe(false);
    expect((await db.doc("gamesVotingPolls/poll").get()).exists).toBe(false);
    expect((await db.doc("gamesBuildXiSubmissions/poll_user").get()).exists).toBe(false);
    expect((await db.doc("gamesVotingPolls/other").get()).exists).toBe(true);
    expect((await db.doc("gamesBuildXiSubmissions/other_user").get()).exists).toBe(true);
    expect((await db.collection("playerMergeAutomationLocks").get()).empty).toBe(true);
  });
  it("holds the reset lease throughout actual recursive deletions, blocking merge and restore", async () => {
    const recursiveDelete = db.recursiveDelete.bind(db);
    const spy = vi.spyOn(db, "recursiveDelete").mockImplementation(async (reference, bulkWriter) => {
      const leases = await db.collection("playerMergeAutomationLocks").get();
      expect(leases.size).toBe(1);
      expect(leases.docs[0].get("kind")).toBe("games-reset");
      for (const action of ["apply", "restore-apply"] as const) {
        await expect(acquirePlayerMergeLock(db, action)).rejects.toThrow("Automatismi in corso");
      }
      return recursiveDelete(reference, bulkWriter);
    });
    try {
      expect((await call()).status).toBe(200);
      expect(spy).toHaveBeenCalledTimes(2);
    } finally { spy.mockRestore(); }
    expect((await db.collection("playerMergeAutomationLocks").get()).empty).toBe(true);
    const token = await acquirePlayerMergeLock(db, "restore-apply");
    await releasePlayerMergeLock(db, token);
  });
  it("releases its own reset lease on validation failure", async () => {
    expect((await call("missing")).status).toBe(404);
    await assertUntouched();
  });
});
