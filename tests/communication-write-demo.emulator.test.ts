import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { initializeApp, deleteApp, type App } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { communicationVersion, writeCommunicationDemo } from "../src/services/discipline/communicationWriteDemo";
import { canApplyMergeInDemo, DEMO_PROJECT } from "../src/services/player/playerMergeSafety";
import { shadowRowId } from "../src/services/player/playerMergeShadowIndex";
let app: App;
let db: Firestore;
const seasonId = "r44comm-season";
const playerId = "r44comm-player";
const content = { title: "Demo", judgeSanctions: [{ playerId }], directRedSanctions: [], accumulationSanctions: [], warnings: [], clubFines: [] };
const request = (week: number) => ({ seasonId, week, phase: "regular" as const, action: "draft" as const, expectedVersion: null, content });
beforeAll(async () => {
  if (process.env.GCLOUD_PROJECT !== DEMO_PROJECT || process.env.FIREBASE_ADMIN_PROJECT_ID !== DEMO_PROJECT ||
    !canApplyMergeInDemo(process.env, DEMO_PROJECT) || !/^127\.0\.0\.1:\d+$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST ?? "")) throw new Error("SOLO EMULATORI DEMO");
  app = initializeApp({ projectId: DEMO_PROJECT }, "communication-demo");
  db = getFirestore(app, "default");
  expect(await db.listCollections()).toHaveLength(0);
  await db.doc(`seasons/${seasonId}`).set({ synthetic: true, status: "active" });
  await db.doc(`players/${playerId}`).set({ synthetic: true });
});
afterAll(async () => { if (db) await db.terminate(); if (app) await deleteApp(app); });
describe("Communication draft transaction demo", () => {
  it("creates regular and final stage drafts and indexes both", async () => {
    for (const phase of ["regular", "finalStage"] as const) {
      const id = await writeCommunicationDemo(db, { ...request(1), phase });
      const path = `${phase === "regular" ? "officialCommunications" : "finalStageOfficialCommunications"}/${id}`;
      expect((await db.doc(path).get()).get("status")).toBe("draft");
      expect((await db.doc(`playerMergeShadowIndexRows/${shadowRowId(path)}`).get()).get("authorization")).toBe(false);
    }
  });
  it.each(["judgeSanctions", "directRedSanctions", "accumulationSanctions", "warnings"])("rejects missing players in %s", async field => {
    await expect(writeCommunicationDemo(db, { ...request(2), content: { ...content, [field]: [{ playerId: "r44comm-missing" }] } })).rejects.toThrow("COMM_PLAYER_UNAVAILABLE");
    expect((await db.doc(`officialCommunications/${seasonId}-mw2`).get()).exists).toBe(false);
  });
  it("blocks tombstones even if the player exists", async () => {
    const ref = db.doc(`playerMergeTombstones/${playerId}`);
    await ref.set({ synthetic: true });
    try { await expect(writeCommunicationDemo(db, request(3))).rejects.toThrow("COMM_PLAYER_UNAVAILABLE"); }
    finally { await ref.delete(); }
  });
  it("blocks a held mutex", async () => {
    const ref = db.doc("playerMergeLocks/global"); await ref.set({ synthetic: true });
    try { await expect(writeCommunicationDemo(db, request(4))).rejects.toThrow("COMM_BUSY"); }
    finally { await ref.delete(); }
  });
  it("blocks stale drafts and allows version-matched changes", async () => {
    const id = await writeCommunicationDemo(db, request(5));
    const ref = db.doc(`officialCommunications/${id}`);
    const version = communicationVersion((await ref.get()).updateTime);
    await expect(writeCommunicationDemo(db, request(5))).rejects.toThrow("COMM_STALE");
    await writeCommunicationDemo(db, { ...request(5), expectedVersion: version, content: { ...content, title: "Updated" } });
    expect((await ref.get()).get("title")).toBe("Updated");
  });
  it("retracts a historical publication without replacing its references", async () => {
    const ref = db.doc(`officialCommunications/${seasonId}-mw6`);
    const historical = [{ playerId: "r44comm-missing" }];
    await ref.set({ ...content, judgeSanctions: historical, status: "published" });
    const version = communicationVersion((await ref.get()).updateTime);
    await writeCommunicationDemo(db, { ...request(6), action: "unpublish", expectedVersion: version });
    expect((await ref.get()).get("judgeSanctions")).toEqual(historical);
    expect((await ref.get()).get("status")).toBe("draft");
  });
  it("rejects publication and real season identifiers", async () => {
    await expect(writeCommunicationDemo(db, { ...request(7), seasonId: "real-season" })).rejects.toThrow("COMM_INVALID");
    await expect(writeCommunicationDemo(db, { ...request(7), action: "publish" as never })).rejects.toThrow("COMM_INVALID");
  });
});
