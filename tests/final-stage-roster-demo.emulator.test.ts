import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { initializeApp, deleteApp, type App } from "firebase-admin/app";
import { getFirestore, Timestamp, type Firestore } from "firebase-admin/firestore";
import { writeFinalStageRosterDemo } from "../src/services/final-stage/finalStageRosterDemo";
import { canApplyMergeInDemo, DEMO_PROJECT } from "../src/services/player/playerMergeSafety";
let app: App;
let db: Firestore;
const seasonId = "r44fs-season";
const teamId = "r44fs-team";
const row = (n: number) => ({ seasonId, teamId, playerId: `r44fs-p${n}`, role: "Attaccante", shirtNumber: n });
const roster = () => db.collection("finalStagePlayers").where("seasonId", "==", seasonId).get();
beforeAll(async () => {
  if (process.env.GCLOUD_PROJECT !== DEMO_PROJECT || !canApplyMergeInDemo(process.env, DEMO_PROJECT) ||
      !/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST || "")) throw new Error("SOLO EMULATORI DEMO");
  app = initializeApp({ projectId: DEMO_PROJECT }, "final-stage-roster-r44");
  db = getFirestore(app, "default");
  if (Reflect.get(db, "projectId") !== DEMO_PROJECT) throw new Error("Invalid project");
  expect(await db.listCollections()).toHaveLength(0);
  const batch = db.batch();
  batch.set(db.doc(`seasons/${seasonId}`), { synthetic: true, status: "draft" });
  batch.set(db.doc(`seasons/${seasonId}/teamEntries/${teamId}`), { teamId, status: "active" });
  for (let n = 1; n <= 35; n++) {
    batch.set(db.doc(`players/${row(n).playerId}`), { synthetic: true });
    batch.set(db.doc(`seasonPlayers/r44fs-r${n}`), { ...row(n), status: n === 35 ? "withdrawn" : "active", createdAt: Timestamp.now() });
  }
  await batch.commit();
});
afterAll(async () => { if (db) await db.terminate(); if (app) await deleteApp(app); });
describe("R4.4D Final Stage demo transaction", () => {
  it("imports 30 rows in one transaction", async () => {
    expect(await writeFinalStageRosterDemo(db, { seasonId, players: Array.from({ length: 30 }, (_, i) => row(i + 1)) })).toEqual({ created: 30, removed: 0 });
    expect((await roster()).size).toBe(30);
  });
  it("rejects duplicate imports and duplicate input", async () => {
    await expect(writeFinalStageRosterDemo(db, { seasonId, players: [row(1)] })).rejects.toThrow("FINAL_STAGE_DUPLICATE");
    await expect(writeFinalStageRosterDemo(db, { seasonId, players: [row(31), row(31)] })).rejects.toThrow("FINAL_STAGE_DUPLICATE");
    expect((await roster()).size).toBe(30);
  });
  it("rejects missing players and preserves the old roster", async () => {
    await expect(writeFinalStageRosterDemo(db, { seasonId, replaceTeamId: teamId, players: [row(999)] })).rejects.toThrow("PLAYER_MERGE_MISSING");
    expect((await roster()).size).toBe(30);
  });
  it("rejects tombstoned players even when their profile exists", async () => {
    const tombstone = db.doc(`playerMergeTombstones/${row(31).playerId}`);
    await tombstone.set({ synthetic: true });
    try {
      await expect(writeFinalStageRosterDemo(db, { seasonId, replaceTeamId: teamId, players: [row(31)] })).rejects.toThrow("PLAYER_MERGE_MISSING");
      expect((await roster()).size).toBe(30);
    } finally { await tombstone.delete(); }
  });
  it("rejects withdrawn membership", async () => {
    await expect(writeFinalStageRosterDemo(db, { seasonId, replaceTeamId: teamId, players: [row(35)] })).rejects.toThrow("FINAL_STAGE_INELIGIBLE");
    expect((await roster()).size).toBe(30);
  });
  it("rejects a held global mutex", async () => {
    const lock = db.doc("playerMergeLocks/global");
    await lock.set({ synthetic: true });
    try {
      await expect(writeFinalStageRosterDemo(db, { seasonId, replaceTeamId: teamId, players: [row(31)] })).rejects.toThrow("PLAYER_MERGE_BUSY");
      expect((await roster()).size).toBe(30);
    } finally { await lock.delete(); }
  });
  it("replaces a roster atomically", async () => {
    expect(await writeFinalStageRosterDemo(db, { seasonId, replaceTeamId: teamId, players: [row(31), row(32)] })).toEqual({ created: 2, removed: 30 });
    expect((await roster()).docs.map(d => d.get("playerId")).sort()).toEqual([row(31).playerId, row(32).playerId]);
  });
  it("serializes concurrent duplicate creation", async () => {
    const results = await Promise.allSettled([1, 2].map(() => writeFinalStageRosterDemo(db, { seasonId, players: [row(33)] })));
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect((await roster()).docs.filter(d => d.get("playerId") === row(33).playerId)).toHaveLength(1);
  });
  it("rejects non-synthetic IDs and oversize inputs", async () => {
    await expect(writeFinalStageRosterDemo(db, { seasonId: "real", players: [row(34)] })).rejects.toThrow("FINAL_STAGE_INVALID_REQUEST");
    await expect(writeFinalStageRosterDemo(db, { seasonId, players: Array.from({ length: 501 }, (_, i) => row(i)) })).rejects.toThrow("FINAL_STAGE_INVALID_REQUEST");
  });
});
