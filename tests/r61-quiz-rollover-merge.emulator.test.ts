import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Firestore } from "firebase-admin/firestore";
import type { App } from "firebase-admin/app";
import { withGameOperationWrite } from "@/src/server/games/PlayerMergeGameWriteGuard";
import { acquirePlayerMergeLock, releasePlayerMergeLock } from "@/src/services/player/playerMergeLock";

// The merge safety module permits this exact demo ID only. This file must
// run in a separate emulator invocation from the route test.
const projectId = "demo-ludi-player-merge-v3";
let db: Firestore;
let app: App;
beforeAll(async () => {
  if (process.env.GCLOUD_PROJECT !== projectId || process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:8188") throw new Error("EMULATORE MERGE DEMO OBBLIGATORIO");
  vi.stubEnv("LUDI_PLAYER_MERGE_ENABLED", "true");
  vi.stubEnv("LUDI_PLAYER_MERGE_V3_DEMO", "true");
  const { initializeApp } = await import("firebase-admin/app");
  const { getFirestore } = await import("firebase-admin/firestore");
  app = initializeApp({ projectId }, "r61-quiz-merge-exclusion");
  db = getFirestore(app, "default");
});
afterAll(async () => {
  vi.unstubAllEnvs();
  if (db) await db.terminate();
  if (app) await (await import("firebase-admin/app")).deleteApp(app);
});
describe("R6.1A.4 actual merge mutex and quiz rollover exclusion", () => {
  it("refuses merge and restore while a rollover lease is owned", async () => {
    await withGameOperationWrite(db, "quiz-rollover", async () => {
      for (const action of ["apply", "restore-apply"] as const) {
        await expect(acquirePlayerMergeLock(db, action)).rejects.toThrow("Automatismi in corso");
      }
    });
    const token = await acquirePlayerMergeLock(db, "apply");
    try {
      const work = vi.fn(async () => true);
      await expect(withGameOperationWrite(db, "quiz-rollover", work)).rejects.toThrow("PLAYER_MERGE_BUSY");
      expect(work).not.toHaveBeenCalled();
      expect((await db.collection("playerMergeAutomationLocks").get()).empty).toBe(true);
    } finally { await releasePlayerMergeLock(db, token); }
  });
  it.each(["quiz-attempt", "games-reset"] as const)("refuses merge/restore under %s leases", async (kind) => {
    await withGameOperationWrite(db, kind, async () => {
      for (const action of ["apply", "restore-apply"] as const) {
        await expect(acquirePlayerMergeLock(db, action)).rejects.toThrow("Automatismi in corso");
      }
    });
    const token = await acquirePlayerMergeLock(db, "apply");
    try {
      const work = vi.fn(async () => true);
      await expect(withGameOperationWrite(db, kind, work)).rejects.toThrow("PLAYER_MERGE_BUSY");
      expect(work).not.toHaveBeenCalled();
    } finally { await releasePlayerMergeLock(db, token); }
    expect((await db.collection("playerMergeAutomationLocks").get()).empty).toBe(true);
  });
  it("allows only one acquisition in a simultaneous merge/rollover race", async () => {
    let release!: () => void;
    let entered!: () => void;
    const pause = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    const rollover = withGameOperationWrite(db, "quiz-rollover", async () => { entered(); await pause; return true; });
    const rollState = Promise.race([started.then(() => true), rollover.then(() => true, () => false)]);
    const merge = acquirePlayerMergeLock(db, "apply");
    const [rollEntered, mergeState] = await Promise.all([rollState, merge.then(token => ({ token }), () => ({ token: null }))]);
    try { expect(Number(rollEntered) + Number(!!mergeState.token)).toBe(1); }
    finally { release(); await Promise.allSettled([rollover]); if (mergeState.token) await releasePlayerMergeLock(db, mergeState.token); }
    expect((await db.collection("playerMergeAutomationLocks").get()).empty).toBe(true);
    expect((await db.doc("playerMergeLocks/global").get()).exists).toBe(false);
  });
});
