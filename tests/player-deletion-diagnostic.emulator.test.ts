import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { initializeApp, deleteApp, type App } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { inspectPlayerDeletion } from "../src/services/player/playerDeletionDiagnostic";
import { canApplyMergeInDemo, DEMO_PROJECT } from "../src/services/player/playerMergeSafety";
let app: App;
let db: Firestore;
beforeAll(async () => {
  if (process.env.GCLOUD_PROJECT !== DEMO_PROJECT || !canApplyMergeInDemo(process.env, DEMO_PROJECT) ||
      !/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST || "")) throw new Error("SOLO EMULATORI DEMO");
  app = initializeApp({ projectId: DEMO_PROJECT }, "deletion-diagnostic-r44");
  db = getFirestore(app, "default");
  if (Reflect.get(db, "projectId") !== DEMO_PROJECT) throw new Error("Invalid project");
  expect(await db.listCollections()).toHaveLength(0);
  const batch = db.batch();
  batch.set(db.doc("players/player-123"), { firstName: "Demo" });
  batch.set(db.doc("players/player-456"), { firstName: "Other" });
  batch.set(db.doc("playerPrivateProfiles/player-123"), { birthYear: 1990 });
  batch.set(db.doc("seasonPlayers/r1"), { playerId: "player-123", status: "inactive" });
  const key = "sp_" + Buffer.from(JSON.stringify(["s1", "player-123"])).toString("base64url");
  batch.set(db.doc(`seasonPlayerKeys/${key}`), { seasonId: "s1" });
  batch.set(db.doc("matchReports/missing/unknownNested/v1"), { ref: db.doc("players/player-123") });
  await batch.commit();
}, 120000);
afterAll(async () => { if (db) await db.terminate(); if (app) await deleteApp(app); });
describe("R4.4D deletion diagnostic emulator", () => {
  it("detects inactive roster, encoded key and unknown nested reference", async () => {
    const result = await inspectPlayerDeletion(db, "player-123");
    expect(result).toMatchObject({ playerExists: true, privateProfileExists: true, referenceCount: 3, authorization: false, exhaustive: false });
    expect(result.references).toContain("matchReports/missing/unknownNested/v1");
    expect((await db.doc("players/player-123").get()).exists).toBe(true);
    expect((await db.doc("playerPrivateProfiles/player-123").get()).exists).toBe(true);
  });
  it("never authorizes even without references", async () => {
    expect(await inspectPlayerDeletion(db, "player-456")).toMatchObject({ playerExists: true, referenceCount: 0, authorization: false, exhaustive: false });
  });
});
