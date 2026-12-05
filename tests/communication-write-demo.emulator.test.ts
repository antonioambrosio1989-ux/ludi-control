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
  it("rejects publication without a saved draft and unknown or non-synthetic seasons", async () => {
    await expect(writeCommunicationDemo(db, { ...request(7), seasonId: "real-season" })).rejects.toThrow("COMM_SEASON");
    await db.doc("seasons/real-season").set({ status: "active" });
    await expect(writeCommunicationDemo(db, { ...request(7), seasonId: "real-season" })).rejects.toThrow("COMM_SEASON");
    await expect(writeCommunicationDemo(db, { ...request(7), action: "publish", content: undefined })).rejects.toThrow("COMM_DRAFT_REQUIRED");
  });
});

const sanction = { id: "red-demo", playerId, playerName: "Demo", teamId: "team-demo", teamName: "Demo team", suspensionMatches: 2 };
const publish = async (week: number, phase: "regular" | "finalStage" = "regular") => {
  const path = `${phase === "regular" ? "officialCommunications" : "finalStageOfficialCommunications"}/${seasonId}-${phase === "regular" ? "mw" : "fs"}${week}`;
  return writeCommunicationDemo(db, { seasonId, week, phase, action: "publish", expectedVersion: communicationVersion((await db.doc(path).get()).updateTime) });
};
const seedRed = async (id: string, week: number, servedMatches = 0, servedMatchweeks: number[] = []) => {
  await db.doc(`disciplinarySuspensions/${id}`).set({ seasonId, playerId, playerName: "Demo", teamId: "team-demo", teamName: "Demo team",
    reason: "directRed", sourceMatchweek: week, totalMatches: 1, remainingMatches: 1 - servedMatches, servedMatches, servedMatchweeks, status: servedMatches ? "completed" : "active" });
};
describe("Atomic publication demo", () => {
  it("publishes regular draft, updates automatic suspension and creates judge suspension with shadow rows", async () => {
    await seedRed("red-demo", 10);
    const id = await writeCommunicationDemo(db, { ...request(10), content: { ...content, directRedSanctions: [sanction], judgeSanctions: [{ ...sanction, id: "judge-demo" }] } });
    await publish(10);
    expect((await db.doc(`officialCommunications/${id}`).get()).get("status")).toBe("published");
    expect((await db.doc("disciplinarySuspensions/red-demo").get()).get("remainingMatches")).toBe(2);
    const judgePath = `disciplinarySuspensions/judge-${id}-judge-demo`;
    expect((await db.doc(judgePath).get()).get("reason")).toBe("sportsJudge");
    for (const path of [judgePath, "disciplinarySuspensions/red-demo", `officialCommunications/${id}`]) {
      expect((await db.doc(`playerMergeShadowIndexRows/${shadowRowId(path)}`).get()).get("authorization")).toBe(false);
    }
  });
  it("rolls back earlier planned changes if a later sanction is historical", async () => {
    await seedRed("red-first", 11);
    await seedRed("red-historical", 11, 1, [12]);
    const id = await writeCommunicationDemo(db, { ...request(11), content: { ...content, judgeSanctions: [], directRedSanctions: [
      { ...sanction, id: "red-first" }, { ...sanction, id: "red-historical" }] } });
    const ref = db.doc("disciplinarySuspensions/red-first");
    const before = await ref.get();
    await expect(publish(11)).rejects.toThrow("storico");
    expect((await ref.get()).data()).toEqual(before.data());
    expect((await ref.get()).updateTime?.isEqual(before.updateTime!)).toBe(true);
    expect((await db.doc(`officialCommunications/${id}`).get()).get("status")).toBe("draft");
  });
  it("rejects stale publication and a tombstone introduced after draft creation", async () => {
    const id = await writeCommunicationDemo(db, { ...request(12), content: { ...content, judgeSanctions: [{ ...sanction, id: "judge-stale" }] } });
    await expect(writeCommunicationDemo(db, { seasonId, week: 12, phase: "regular", action: "publish", expectedVersion: null })).rejects.toThrow("COMM_STALE");
    const tomb = db.doc(`playerMergeTombstones/${playerId}`);
    await tomb.set({ synthetic: true });
    try { await expect(publish(12)).rejects.toThrow("COMM_PLAYER_UNAVAILABLE"); }
    finally { await tomb.delete(); }
    expect((await db.doc(`officialCommunications/${id}`).get()).get("status")).toBe("draft");
    expect((await db.doc(`disciplinarySuspensions/judge-${id}-judge-stale`).get()).exists).toBe(false);
  });
  it("publishes Final Stage without introducing regular-season suspensions", async () => {
    const id = await writeCommunicationDemo(db, { ...request(13), phase: "finalStage", content: { ...content, judgeSanctions: [{ ...sanction, id: "judge-fs" }] } });
    await publish(13, "finalStage");
    expect((await db.doc(`finalStageOfficialCommunications/${id}`).get()).get("status")).toBe("published");
    expect((await db.doc(`disciplinarySuspensions/judge-${id}-judge-fs`).get()).exists).toBe(false);
  });
  it("rejects a mismatched automatic suspension identity", async () => {
    await seedRed("red-mismatch", 14);
    const id = await writeCommunicationDemo(db, { ...request(14), content: { ...content, judgeSanctions: [], directRedSanctions: [{ ...sanction, id: "red-mismatch", teamId: "other-team" }] } });
    await expect(publish(14)).rejects.toThrow("COMM_SUSPENSION_IDENTITY");
    expect((await db.doc(`officialCommunications/${id}`).get()).get("status")).toBe("draft");
  });
});

describe("Residual automatic suspensions", () => {
  it("publishes a still-active suspension originating in an earlier Matchweek", async () => {
    await seedRed("red-residual", 15);
    const ref = db.doc("disciplinarySuspensions/red-residual");
    await ref.update({ totalMatches: 3, servedMatches: 1, remainingMatches: 2, servedMatchweeks: [16], status: "active" });
    const id = await writeCommunicationDemo(db, { ...request(17), content: { ...content, judgeSanctions: [], directRedSanctions: [{ ...sanction, id: "red-residual", suspensionMatches: 3 }] } });
    await publish(17);
    expect((await ref.get()).data()).toMatchObject({ sourceMatchweek: 15, servedMatches: 1, servedMatchweeks: [16], totalMatches: 4, remainingMatches: 3, status: "active" });
    expect((await db.doc(`officialCommunications/${id}`).get()).get("status")).toBe("published");
  });
  it.each(["completed", "cancelled"])("does not reactivate %s automatic suspensions", async status => {
    const key = `red-${status}`;
    await seedRed(key, 18);
    const ref = db.doc(`disciplinarySuspensions/${key}`);
    await ref.update({ status, remainingMatches: 0, servedMatches: status === "completed" ? 1 : 0, servedMatchweeks: status === "completed" ? [19] : [] });
    const week = status === "completed" ? 20 : 21;
    const id = await writeCommunicationDemo(db, { ...request(week), content: { ...content, judgeSanctions: [], directRedSanctions: [{ ...sanction, id: key }] } });
    const before = await ref.get();
    await expect(publish(week)).rejects.toThrow("COMM_SUSPENSION_INACTIVE");
    expect((await ref.get()).updateTime?.isEqual(before.updateTime!)).toBe(true);
    expect((await db.doc(`officialCommunications/${id}`).get()).get("status")).toBe("draft");
  });
  it("rejects a future automatic suspension origin", async () => {
    await seedRed("red-future", 24);
    const id = await writeCommunicationDemo(db, { ...request(22), content: { ...content, judgeSanctions: [], directRedSanctions: [{ ...sanction, id: "red-future" }] } });
    await expect(publish(22)).rejects.toThrow("COMM_SUSPENSION_IDENTITY");
    expect((await db.doc(`officialCommunications/${id}`).get()).get("status")).toBe("draft");
  });
  it("rejects residual suspensions with inconsistent serving history", async () => {
    await seedRed("red-history", 20);
    const ref = db.doc("disciplinarySuspensions/red-history");
    await ref.update({ totalMatches: 4, servedMatches: 2, remainingMatches: 2, servedMatchweeks: [21], status: "active" });
    const id = await writeCommunicationDemo(db, { ...request(23), content: { ...content, judgeSanctions: [], directRedSanctions: [{ ...sanction, id: "red-history" }] } });
    const before = await ref.get();
    await expect(publish(23)).rejects.toThrow("COMM_SUSPENSION_HISTORY_INCOMPLETE");
    expect((await ref.get()).updateTime?.isEqual(before.updateTime!)).toBe(true);
    expect((await db.doc(`officialCommunications/${id}`).get()).get("status")).toBe("draft");
  });
});

async function seedFinalStage(label: string) {
  const season = `r44comm-fs-${label}`, oldPlayer = `r44comm-old-${label}`, redPlayer = `r44comm-red-${label}`;
  const home = `home-${label}`, away = `away-${label}`, matchId = `fs-match-${label}`, oldSuspension = `yellow-${label}`;
  const batch = db.batch();
  batch.set(db.doc(`seasons/${season}`), { synthetic: true, status: "active", regularSeasonClosed: true, finalStageClosed: false });
  batch.set(db.doc(`players/${oldPlayer}`), { firstName: "Old", lastName: "Player", synthetic: true });
  batch.set(db.doc(`players/${redPlayer}`), { firstName: "Red", lastName: "Player", synthetic: true });
  batch.set(db.doc(`teams/${home}`), { name: "Home" }); batch.set(db.doc(`teams/${away}`), { name: "Away" });
  batch.set(db.doc(`finalStageMatches/${matchId}`), { seasonId: season, finalStageWeek: 1, homeTeamId: home, awayTeamId: away, status: "played", date: "2026-01-05", time: "21:00" });
  batch.set(db.doc(`finalStageMatchReports/${matchId}`), { matchId, seasonId: season, status: "published", data: { performances: {
    old: { playerId: oldPlayer, teamId: home, yellowCards: 1, redCards: 0, directRedCards: 0 },
    red: { playerId: redPlayer, teamId: away, yellowCards: 0, redCards: 1, directRedCards: 1 },
  } } });
  batch.set(db.doc(`disciplinaryRecords/${season}-${oldPlayer}`), { seasonId: season, playerId: oldPlayer, playerName: "Old Player", teamId: home, teamName: "Home",
    seasonYellowCards: 5, currentYellowCycle: 5, directRedCards: 0, activeSuspensionIds: [oldSuspension], processedSourceMatchIds: ["rs-match-old"] });
  batch.set(db.doc(`disciplinarySuspensions/${oldSuspension}`), { seasonId: season, playerId: oldPlayer, playerName: "Old Player", teamId: home, teamName: "Home",
    reason: "yellowAccumulation", sourceMatchweek: 1, sourceMatchId: "rs-match-old", totalMatches: 1, servedMatches: 0, remainingMatches: 1,
    servedMatchweeks: [], servedMatchIds: [], status: "active" });
  await batch.commit();
  const target = { seasonId: season, week: 1, phase: "finalStage" as const };
  return { season, oldPlayer, redPlayer, home, away, matchId, oldSuspension, target, ref: db.doc(`finalStageOfficialCommunications/${season}-fs1`) };
}

describe("Atomic Final Stage generation", () => {
  it("serves previous sanctions, records new cards, generates the draft and is idempotent", async () => {
    const f = await seedFinalStage("success");
    const oldRef = db.doc(`disciplinarySuspensions/${f.oldSuspension}`);
    await writeCommunicationDemo(db, { ...f.target, action: "generate", expectedVersion: null });
    expect((await oldRef.get()).data()).toMatchObject({ status: "completed", servedMatches: 1, remainingMatches: 0, servedMatchIds: [f.matchId] });
    const record = db.doc(`disciplinaryRecords/${f.season}-${f.oldPlayer}`);
    expect((await record.get()).data()).toMatchObject({ seasonYellowCards: 6, currentYellowCycle: 1, activeSuspensionIds: [], processedSourceMatchIds: ["rs-match-old", f.matchId] });
    const suspensions = db.collection("disciplinarySuspensions").where("seasonId", "==", f.season);
    expect((await suspensions.get()).size).toBe(2);
    const draft = await f.ref.get();
    expect(draft.get("status")).toBe("draft");
    expect(draft.get("directRedSanctions")).toHaveLength(1);
    expect(draft.get("directRedSanctions")[0].playerId).toBe(f.redPlayer);
    const redPath = (await suspensions.get()).docs.find(doc => doc.id !== f.oldSuspension)!.ref.path;
    for (const path of [record.path, oldRef.path, redPath, f.ref.path])
      expect((await db.doc(`playerMergeShadowIndexRows/${shadowRowId(path)}`).get()).get("authorization")).toBe(false);
    const beforeRecord = await record.get();
    await writeCommunicationDemo(db, { ...f.target, action: "generate", expectedVersion: communicationVersion(draft.updateTime) });
    expect((await suspensions.get()).size).toBe(2);
    expect((await record.get()).updateTime?.isEqual(beforeRecord.updateTime!)).toBe(true);
    await writeCommunicationDemo(db, { ...f.target, action: "publish", expectedVersion: communicationVersion((await f.ref.get()).updateTime) });
    expect((await f.ref.get()).get("status")).toBe("published");
  });
  it("rolls back all staged discipline changes when a report player becomes unavailable", async () => {
    const f = await seedFinalStage("rollback");
    const oldRef = db.doc(`disciplinarySuspensions/${f.oldSuspension}`);
    const record = db.doc(`disciplinaryRecords/${f.season}-${f.oldPlayer}`);
    const before = await oldRef.get(), beforeRecord = await record.get();
    const shadow = db.doc("playerMergeShadowIndexState/global"), revision = await shadow.get();
    const tomb = db.doc(`playerMergeTombstones/${f.redPlayer}`); await tomb.set({ synthetic: true });
    try { await expect(writeCommunicationDemo(db, { ...f.target, action: "generate", expectedVersion: null })).rejects.toThrow("COMM_PLAYER_UNAVAILABLE"); }
    finally { await tomb.delete(); }
    expect((await oldRef.get()).updateTime?.isEqual(before.updateTime!)).toBe(true);
    expect((await record.get()).updateTime?.isEqual(beforeRecord.updateTime!)).toBe(true);
    expect((await db.doc(`disciplinaryRecords/${f.season}-${f.redPlayer}`).get()).exists).toBe(false);
    expect((await f.ref.get()).exists).toBe(false);
    expect((await shadow.get()).updateTime?.isEqual(revision.updateTime!)).toBe(true);
  });
  it("does not process a played match lacking a published report", async () => {
    const f = await seedFinalStage("missing-report");
    await db.doc(`finalStageMatchReports/${f.matchId}`).update({ status: "draft" });
    await expect(writeCommunicationDemo(db, { ...f.target, action: "generate", expectedVersion: null })).rejects.toThrow("COMM_FS_REPORT_REQUIRED");
    expect((await f.ref.get()).exists).toBe(false);
    expect((await db.doc(`disciplinarySuspensions/${f.oldSuspension}`).get()).get("servedMatches")).toBe(0);
  });
  it("refuses older FS generation after a later round started", async () => {
    const f = await seedFinalStage("historical");
    await db.doc("finalStageMatches/fs-later").set({ seasonId: f.season, finalStageWeek: 2, homeTeamId: f.home, awayTeamId: f.away, status: "live", date: "2026-01-12", time: "21:00" });
    await expect(writeCommunicationDemo(db, { ...f.target, action: "generate", expectedVersion: null })).rejects.toThrow("COMM_FS_HISTORICAL");
    expect((await f.ref.get()).exists).toBe(false);
    expect((await db.doc(`disciplinarySuspensions/${f.oldSuspension}`).get()).get("servedMatches")).toBe(0);
  });
});
