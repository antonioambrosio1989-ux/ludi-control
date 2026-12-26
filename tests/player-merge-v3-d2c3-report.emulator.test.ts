import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { initializeApp, deleteApp, getApps, type App } from "firebase-admin/app";
import { getFirestore, Timestamp, type Firestore } from "firebase-admin/firestore";
import { Timestamp as ClientTimestamp } from "firebase/firestore";
import { encodeHallOfChampionsData } from "@/src/services/awards/HallOfChampionsWire";
import { POST as writeChampions } from "../app/api/admin/hall-of-champions/route";
import type { MatchWizardData } from "@/src/types/MatchWizardData";
import { createTemporaryGoalkeeperId, createTemporaryLineupGuestId } from "@/src/services/match/TemporaryMatchPlayer";
import { collectMatchReportMergeableIds } from "@/src/services/match/MatchReportPlayerMergeGuard";

const projectId = "demo-ludi-match-report-v3";
const host = process.env.FIRESTORE_EMULATOR_HOST;
if (!host || !/^(?:127\.0\.0\.1|localhost):\d+$/.test(host) || process.env.GCLOUD_PROJECT !== projectId ||
    (process.env.GOOGLE_CLOUD_PROJECT && process.env.GOOGLE_CLOUD_PROJECT !== projectId)) {
  throw new Error("TEST BLOCCATO: solo Firestore Emulator locale demo-ludi-match-report-v3.");
}
vi.mock("server-only", () => ({}));
vi.mock("@/src/lib/requireAdminApi", () => ({ requireAdminApi: async (request: NextRequest) => {
  if (request.headers.get("authorization") !== "Bearer demo-admin") throw new Error("FORBIDDEN");
  return { uid: "demo-admin" };
} }));
vi.mock("@/src/lib/firebaseAdmin", async () => {
  const { getApps, initializeApp } = await import("firebase-admin/app");
  const { getFirestore } = await import("firebase-admin/firestore");
  const app = getApps().find(a => a.name === "ludi-report-v3-test") ?? initializeApp({ projectId: "demo-ludi-match-report-v3" }, "ludi-report-v3-test");
  return { adminDb: getFirestore(app, "default") };
});
import { POST } from "../app/api/admin/match-report/route";
import { POST as saveAwards } from "../app/api/admin/matchweek-awards/route";
import type { SaveMatchweekAwardsInput } from "@/src/types/MatchweekAwardsPublication";

let app: App;
let db: Firestore;
let matchId: string;
let seasonId: string;
let oldId: string;
let playerId: string;
type Phase = "regular" | "final";
const matchRef = (phase: Phase) => db.collection(phase === "regular" ? "matches" : "finalStageMatches").doc(matchId);
const reportRef = (phase: Phase) => db.collection(phase === "regular" ? "matchReports" : "finalStageMatchReports").doc(matchId);
const jobRef = (phase: Phase) => db.doc(`matchPublicationJobs/${phase}_${matchId}`);
const marker = () => db.doc(`playerMergeTombstones/${oldId}`);
const identity = () => ({ seasonId, homeTeamId: "home", awayTeamId: "away" });
const performance = (id: string) => ({ playerId: id, teamId: "home", status: "rated" as const, vote: 7, goals: 1, assists: 0, yellowCards: 0, redCards: 0 });
const makeReport = (): MatchWizardData => ({ matchId, status: "played", homeScore: 1, awayScore: 0,
  homePresentPlayerIds: [playerId], awayPresentPlayerIds: [], performances: { [playerId]: performance(playerId) },
  goals: [{ id: "goal1", teamId: "home", minute: 5, type: "action", scorerPlayerId: playerId }], mvpPlayerId: playerId });
async function call(action: "draft" | "publish" | "mvp-photo", phase: Phase, input: Record<string, unknown> = {}, authorized = true) {
  const req = new NextRequest("http://localhost/api/admin/match-report", {
    method: "POST", headers: { "content-type": "application/json", ...(authorized ? { authorization: "Bearer demo-admin" } : {}) },
    body: JSON.stringify({ action, phase, matchId, report: makeReport(), expectedMatch: identity(), ...input }),
  });
  const response = await POST(req);
  return { status: response.status, data: await response.json() as { ok?: boolean; code?: string; version?: number; error?: string } };
}
async function expectNoPublication(phase: Phase) {
  expect((await reportRef(phase).get()).exists).toBe(false);
  expect((await jobRef(phase).get()).exists).toBe(false);
  expect((await reportRef(phase).collection("versions").get()).empty).toBe(true);
  expect((await matchRef(phase).get()).data()?.status).toBe("finished");
}
beforeAll(() => {
  app = getApps().find(a => a.name === "ludi-report-v3-test") ?? initializeApp({ projectId }, "ludi-report-v3-test");
  db = getFirestore(app, "default");
});
beforeEach(async () => {
  matchId = `match_${randomUUID()}`;
  seasonId = `season_${randomUUID()}`;
  oldId = `old_${randomUUID()}`;
  playerId = `player_${randomUUID()}`;
  await Promise.all([
    db.doc("playerMergeLocks/global").delete(),
    db.doc("historicalArchiveLocks/global").delete(),
    db.doc(`seasons/${seasonId}`).set({ status: "active", competitionId: "demo-competition" }),
    matchRef("regular").set({ ...identity(), status: "finished", homeScore: 3, awayScore: 2, published: true }),
    matchRef("final").set({ ...identity(), status: "finished", homeScore: 3, awayScore: 2, published: true }),
  ]);
});
afterAll(async () => {
  await db.doc("playerMergeLocks/global").delete();
  await db.doc("historicalArchiveLocks/global").delete();
  await deleteApp(app);
});

describe("V3-D2C3 protected report API on isolated named Firestore", () => {
  it("rejects unauthorized and malformed requests before any writes", async () => {
    expect((await call("draft", "regular", {}, false)).status).toBe(403);
    expect((await call("draft", "regular", { report: { ...makeReport(), unexpectedPlayerId: oldId } })).status).toBe(400);
    expect((await call("publish", "regular", { expectedMatch: null })).status).toBe(400);
    await expectNoPublication("regular");
  });
  const cases: Array<[string, (report: MatchWizardData, id: string) => void]> = [
    ["home attendance", (r, id) => { r.homePresentPlayerIds.push(id); }],
    ["away attendance", (r, id) => { r.awayPresentPlayerIds.push(id); }],
    ["performance key", (r, id) => { r.performances[id] = performance(r.mvpPlayerId!); }],
    ["performance value", (r, id) => { r.performances.other = performance(id); }],
    ["goal scorer", (r, id) => { r.goals[0].scorerPlayerId = id; }],
    ["goal assist", (r, id) => { r.goals[0].assistPlayerId = id; }],
    ["MVP", (r, id) => { r.mvpPlayerId = id; }],
  ];
  it.each(cases)("rejects stale %s in drafts and publications of both phases", async (_label, mutate) => {
    await marker().set({ targetPlayerId: playerId, version: "v3-d2c2" });
    const report = makeReport(); mutate(report, oldId);
    for (const phase of ["regular", "final"] as const) {
      for (const action of ["draft", "publish"] as const) {
        expect(await call(action, phase, { report })).toMatchObject({ status: 409, data: { code: "STALE_REPORT_PLAYER" } });
      }
      await expectNoPublication(phase);
    }
  });
  it("deduplicates IDs and recognizes temporary players without permanent profiles", async () => {
    const report = makeReport();
    const guest = createTemporaryLineupGuestId({ teamId: "away", guestId: "guest", name: "Mario Rossi", role: "Attaccante" });
    const goalkeeper = createTemporaryGoalkeeperId({ teamId: "home", firstName: "Luigi", lastName: "Verdi" });
    report.homePresentPlayerIds.push(goalkeeper); report.awayPresentPlayerIds.push(guest);
    report.performances[guest] = { ...performance(guest), teamId: "away" };
    report.performances[goalkeeper] = performance(goalkeeper);
    report.mvpPlayerId = goalkeeper;
    report.goals[0].assistPlayerId = goalkeeper;
    expect(collectMatchReportMergeableIds(report)).toEqual([playerId]);
    expect((await db.doc(`players/${playerId}`).get()).exists).toBe(false);
    for (const phase of ["regular", "final"] as const) {
      expect(await call("draft", phase, { report })).toMatchObject({ status: 200, data: { ok: true } });
      expect(await call("publish", phase, { report, expectedVersion: 1 })).toMatchObject({ status: 200, data: { version: 1 } });
      expect((await reportRef(phase).get()).data()?.data).toEqual(report);
    }
  });
  it("E16 preserves archived match attendance and goals but rejects archived MVP", async () => {
    const archived = createTemporaryLineupGuestId({teamId:"home",guestId:"archived-"+"b".repeat(64),name:"Demo Archived",role:"Attaccante"});
    const report = makeReport();
    report.homePresentPlayerIds.push(archived);
    report.performances[archived] = performance(archived);
    report.goals[0].scorerPlayerId = archived;
    for (const phase of ["regular", "final"] as const) {
      for (const action of ["draft", "publish"] as const)
        expect(await call(action, phase, {report:{...report,mvpPlayerId:archived}})).toMatchObject({status:409,data:{code:"STALE_REPORT_PLAYER"}});
      await expectNoPublication(phase);
      expect(await call("publish",phase,{report,expectedVersion:0})).toMatchObject({status:200,data:{version:1}});
      expect((await reportRef(phase).get()).data()?.data).toEqual(report);
      expect((await reportRef(phase).collection("versions").doc("1").get()).data()?.data).toEqual(report);
    }
    await reportRef("regular").update({"data.mvpPlayerId":archived});
    expect(await call("mvp-photo","regular",{expectedMvpPlayerId:archived,expectedVersion:1,photoUrl:"https://example.test/mvp.jpg"})).toMatchObject({status:409,data:{code:"STALE_REPORT_PLAYER"}});
  });
  it("replaces nested draft data completely while preserving external metadata", async () => {
    const previous = makeReport(); previous.performances[oldId] = performance(oldId); previous.mvpPhotoUrl = "https://example.test/old.jpg";
    await marker().set({ targetPlayerId: playerId, version: "v3-d2c2" });
    for (const phase of ["regular", "final"] as const) {
      await reportRef(phase).set({ matchId, seasonId, status: "draft", version: 1, data: previous, customMetadata: "preserved" });
      expect((await call("draft", phase)).status).toBe(200);
      expect((await reportRef(phase).get()).data()).toMatchObject({ status: "draft", version: 1, customMetadata: "preserved" });
      expect((await reportRef(phase).get()).data()?.data).toEqual(makeReport());
      expect(await call("publish", phase, { expectedVersion: 1 })).toMatchObject({ status: 200, data: { version: 1 } });
      expect((await reportRef(phase).collection("versions").doc("1").get()).data()?.data).toEqual(makeReport());
      expect((await jobRef(phase).get()).data()).toMatchObject({ status: "pending", version: 1 });
      expect((await matchRef(phase).get()).data()?.status).toBe("played");
    }
  });
  it("blocks all server report writes while merge lock is held, then resumes", async () => {
    await reportRef("regular").set({ matchId, seasonId, status: "published", version: 1, data: makeReport() });
    const before = (await reportRef("regular").get()).data();
    await db.doc("playerMergeLocks/global").set({ token: "demo", action: "apply" });
    try {
      for (const phase of ["regular", "final"] as const) {
        for (const action of ["draft", "publish"] as const) {
          expect(await call(action, phase)).toMatchObject({ status: 409, data: { code: "PLAYER_MERGE_BUSY" } });
        }
      }
      expect(await call("mvp-photo", "regular", { expectedMvpPlayerId: playerId, expectedVersion: 1, photoUrl: "https://example.test/mvp.jpg" })).toMatchObject({ status: 409, data: { code: "PLAYER_MERGE_BUSY" } });
      expect((await reportRef("regular").get()).data()).toEqual(before);
      await expectNoPublication("final");
    } finally { await db.doc("playerMergeLocks/global").delete(); }
    expect((await call("draft", "final")).status).toBe(200);
  });
  it("does not overwrite a published report on autosave and preserves immutable history on republish", async () => {
    expect(await call("publish", "regular", { expectedVersion: 0 })).toMatchObject({ status: 200, data: { version: 1 } });
    const v1 = (await reportRef("regular").collection("versions").doc("1").get()).data();
    const edited = { ...makeReport(), homeScore: 2 };
    expect((await call("draft", "regular", { report: edited })).status).toBe(200);
    expect((await reportRef("regular").get()).data()?.data).toEqual(makeReport());
    expect(await call("publish", "regular", { report: edited, expectedVersion: 0 })).toMatchObject({ status: 409, data: { code: "STALE_VERSION" } });
    expect(await call("publish", "regular", { report: edited, expectedVersion: 1 })).toMatchObject({ status: 200, data: { version: 2 } });
    expect((await reportRef("regular").collection("versions").doc("1").get()).data()).toEqual(v1);
    expect((await reportRef("regular").get()).data()?.data).toEqual(edited);
    // Regular publication preserves the pre-existing live score until normal processing.
    expect((await matchRef("regular").get()).data()).toMatchObject({ homeScore: 3, awayScore: 2 });
  });
  it("preserves score and penalty semantics of final-stage publication and postponement", async () => {
    const report = { ...makeReport(), extraTimePlayed: true, homePenalties: 4, awayPenalties: 3 };
    expect((await call("publish", "final", { report, expectedVersion: 0 })).status).toBe(200);
    expect((await matchRef("final").get()).data()).toMatchObject({ status: "played", homeScore: 1, awayScore: 0, extraTimePlayed: true, homePenalties: 4, awayPenalties: 3 });
    expect((await call("publish", "final", { report: { ...makeReport(), status: "postponed", homeScore: 0 }, expectedVersion: 1 })).status).toBe(200);
    expect((await matchRef("final").get()).data()).toMatchObject({ status: "postponed", homeScore: 1, awayScore: 0, homePenalties: 4 });
  });
  it("rejects stale match identity, live publication, active processing and closed season without partial writes", async () => {
    expect(await call("publish", "regular", { expectedMatch: { ...identity(), homeTeamId: "changed" } })).toMatchObject({ status: 409, data: { code: "STALE_MATCH" } });
    await matchRef("regular").update({ status: "live" });
    expect(await call("publish", "regular")).toMatchObject({ status: 409, data: { code: "LIVE_MATCH" } });
    await matchRef("regular").update({ status: "finished" });
    await db.doc(`matchPublicationLocks/${seasonId}`).set({ expiresAtMs: Date.now() + 60000 });
    expect(await call("publish", "regular")).toMatchObject({ status: 409, data: { code: "PUBLICATION_BUSY" } });
    await db.doc(`seasons/${seasonId}`).update({ status: "completed" });
    expect(await call("draft", "regular")).toMatchObject({ status: 409, data: { code: "SEASON_CLOSED" } });
    await expectNoPublication("regular");
  });
  it("rejects an existing version rather than overwriting history", async () => {
    const versionRef = reportRef("regular").collection("versions").doc("1");
    await versionRef.set({ immutable: true });
    expect(await call("publish", "regular")).toMatchObject({ status: 409, data: { code: "VERSION_EXISTS" } });
    expect((await versionRef.get()).data()).toEqual({ immutable: true });
    expect((await reportRef("regular").get()).exists).toBe(false);
    expect((await jobRef("regular").get()).exists).toBe(false);
  });
  it("binds an MVP photo to the original identity and version without rewriting the report", async () => {
    await reportRef("regular").set({ matchId, seasonId, status: "published", version: 2, data: makeReport(), metadata: "keep" });
    const photoUrl = "https://example.test/mvp.jpg";
    for (const input of [{ expectedMvpPlayerId: oldId, expectedVersion: 2 }, { expectedMvpPlayerId: playerId, expectedVersion: 1 }]) {
      expect(await call("mvp-photo", "regular", { ...input, photoUrl })).toMatchObject({ status: 409, data: { code: "STALE_MVP" } });
    }
    await db.doc(`playerMergeTombstones/${playerId}`).set({ targetPlayerId: oldId });
    expect(await call("mvp-photo", "regular", { expectedMvpPlayerId: playerId, expectedVersion: 2, photoUrl })).toMatchObject({ status: 409, data: { code: "STALE_REPORT_PLAYER" } });
    await db.doc(`playerMergeTombstones/${playerId}`).delete();
    expect((await call("mvp-photo", "regular", { expectedMvpPlayerId: playerId, expectedVersion: 2, photoUrl })).status).toBe(200);
    expect((await reportRef("regular").get()).data()).toMatchObject({ status: "published", version: 2, metadata: "keep", data: { ...makeReport(), mvpPhotoUrl: photoUrl } });
    expect((await call("mvp-photo", "regular", { expectedMvpPlayerId: playerId, expectedVersion: 2, photoUrl })).status).toBe(409);
  });
});

const awardsRef = () => db.doc(`matchweekAwards/${seasonId}-mw1`);
const snapshotPlayer = (id: string) => ({ playerId: id, playerName: "Demo", teamId: "home", teamName: "Home", role: "Portiere" });
function makeAwards(): SaveMatchweekAwardsInput {
  const lineup = () => ({ goalkeeperPlayerId: playerId, defenderPlayerIds: [playerId], forwardPlayerIds: [], outfieldPlayerIds: [playerId] });
  return { seasonId, matchweek: 1, suggestedMvpPlayerId: playerId, confirmedMvpPlayerId: playerId,
    confirmedMvpPlayer: snapshotPlayer(playerId), suggestedLineup: lineup(), confirmedLineup: lineup(),
    confirmedTeamOfWeekPlayers: [snapshotPlayer(playerId)], status: "published", topFiveConfirmed: true, playerOfTheWeekConfirmed: true };
}
async function callAwards(input: unknown, authorized = true) {
  const request = new NextRequest("http://localhost/api/admin/matchweek-awards", { method: "POST",
    headers: { "content-type": "application/json", ...(authorized ? { authorization: "Bearer demo-admin" } : {}) }, body: JSON.stringify(input) });
  const response = await saveAwards(request);
  return { status: response.status, data: await response.json() as { ok?: boolean; code?: string } };
}
describe("V3-D2C4B2 Matchweek Awards reference guard", () => {
  it("rejects unauthorized and unknown nested fields", async () => {
    expect((await callAwards(makeAwards(), false)).status).toBe(403);
    expect((await callAwards({ ...makeAwards(), confirmedLineup: { ...makeAwards().confirmedLineup, unexpectedPlayerId: oldId } })).status).toBe(400);
    expect((await awardsRef().get()).exists).toBe(false);
  });
  it("checks every supported player reference including lineup arrays and snapshots", async () => {
    await marker().set({ targetPlayerId: playerId });
    const cases: Array<(a: SaveMatchweekAwardsInput) => void> = [
      a => { a.suggestedMvpPlayerId = oldId; }, a => { a.confirmedMvpPlayerId = oldId; },
      a => { a.confirmedMvpPlayer = snapshotPlayer(oldId); }, a => { a.confirmedTeamOfWeekPlayers.push(snapshotPlayer(oldId)); },
    ];
    for (const field of ["suggestedLineup", "confirmedLineup"] as const) {
      cases.push(a => { a[field].goalkeeperPlayerId = oldId; });
      for (const list of ["defenderPlayerIds", "forwardPlayerIds", "outfieldPlayerIds"] as const) {
        cases.push(a => { a[field][list] = [oldId]; });
      }
    }
    for (const alter of cases) {
      const a = makeAwards(); alter(a);
      expect(await callAwards(a)).toMatchObject({ status: 409, data: { code: "STALE_AWARDS_PLAYER" } });
      expect((await awardsRef().get()).exists).toBe(false);
    }
  });
  it("E16 rejects archived player in every supported award slot", async () => {
    const archived = createTemporaryLineupGuestId({teamId:"home",guestId:"archived-"+"c".repeat(64),name:"Demo Archived",role:"Difensore"});
    const variants: SaveMatchweekAwardsInput[] = [];
    variants.push({...makeAwards(),suggestedMvpPlayerId:archived});
    variants.push({...makeAwards(),confirmedMvpPlayerId:archived});
    variants.push({...makeAwards(),confirmedMvpPlayer:snapshotPlayer(archived)});
    variants.push({...makeAwards(),confirmedTeamOfWeekPlayers:[snapshotPlayer(archived)]});
    for(const field of ["suggestedLineup","confirmedLineup"] as const) {
      const a=makeAwards();a[field].goalkeeperPlayerId=archived;variants.push(a);
      for(const list of ["defenderPlayerIds","forwardPlayerIds","outfieldPlayerIds"] as const){
        const b=makeAwards();b[field][list]=[archived];variants.push(b);
      }
    }
    for(const input of variants){
      expect(await callAwards(input)).toMatchObject({status:409,data:{code:"STALE_AWARDS_PLAYER"}});
      expect((await awardsRef().get()).exists).toBe(false);
    }
    expect(await callAwards(makeAwards())).toMatchObject({status:200,data:{ok:true}});
  });
  it("does not alter an existing award on stale input and permits corrected input", async () => {
    expect((await callAwards(makeAwards())).status).toBe(200);
    const before = (await awardsRef().get()).data();
    await marker().set({ targetPlayerId: playerId });
    expect(await callAwards({ ...makeAwards(), suggestedMvpPlayerId: ` ${oldId} ` })).toMatchObject({ status: 409, data: { code: "STALE_AWARDS_PLAYER" } });
    expect((await awardsRef().get()).data()).toEqual(before);
    expect((await callAwards(makeAwards())).status).toBe(200);
  });
  it("rejects writes while merge is occupied and resumes after unlock", async () => {
    const lock = db.doc("playerMergeLocks/global");
    await lock.set({ token: "occupied" });
    try {
      expect(await callAwards(makeAwards())).toMatchObject({ status: 409, data: { code: "PLAYER_MERGE_BUSY" } });
      expect((await awardsRef().get()).exists).toBe(false);
    } finally { await lock.delete(); }
    expect((await callAwards(makeAwards())).status).toBe(200);
  });
  it("preserves unspecified metadata and allows both types of temporary players", async () => {
    const a = makeAwards();
    const gk = createTemporaryGoalkeeperId({teamId: "home", firstName: "Demo", lastName: "GK"});
    const guest = createTemporaryLineupGuestId({teamId: "home", guestId: "guest", name: "Demo Guest", role: "Difensore"});
    a.confirmedLineup.goalkeeperPlayerId = gk;
    a.confirmedLineup.outfieldPlayerIds = [guest];
    a.confirmedTeamOfWeekPlayers = [snapshotPlayer(gk), snapshotPlayer(guest)];
    await awardsRef().set({ metadata: "keep", ludiWeekInstagramPostIds: { gotw: "old-post" }, confirmedLineup: { unused: "remove" } });
    expect((await callAwards(a)).status).toBe(200);
    const after = (await awardsRef().get()).data();
    expect(after).toMatchObject({ metadata: "keep", ludiWeekInstagramPostIds: { gotw: "old-post" }, confirmedTeamOfWeekPlayers: a.confirmedTeamOfWeekPlayers });
    expect(after?.confirmedLineup.unused).toBeUndefined();
  });
  it("enforces publication prerequisites on the server", async () => {
    expect(await callAwards({ ...makeAwards(), ludiWeekPublished: true })).toMatchObject({ status: 400, data: { code: "INVALID_PUBLICATION" } });
    expect((await awardsRef().get()).exists).toBe(false);
    const a = makeAwards();
    a.confirmedTeamOfWeekPlayers = [playerId, "two", "three", "four", "five"].map(snapshotPlayer);
    expect((await callAwards({ ...a, ludiWeekPublished: true, topFiveImageUrl: "https://example.test/top.jpg", playerOfTheWeekImageUrl: "https://example.test/mvp.jpg", ludiWeekInstagramPostIds: { gotw: "post" } })).status).toBe(200);
    expect((await awardsRef().get()).data()).toMatchObject({ ludiWeekPublished: true, ludiWeekInstagramPostIds: { gotw: "post" } });
  });
});

const championsRef = (id: string) => db.doc(`hallOfChampions/${id}`);
const archiveRef = () => db.doc("historicalArchiveLocks/global");
function championsData(id = playerId) {
  return { seasonId, seasonName: "2025/26", competitionName: "Premier League", championTeamName: "Home", runnerUpTeamName: "Away",
    championScore: 2, runnerUpScore: 1, finalGoals: [], roster: [{ playerId: id }],
    finalReport: { homePlayers: [{ playerId }], awayPlayers: [{ playerId }] } };
}
async function callChampions(input: object, authorized = true) {
  const req = new NextRequest("http://localhost/api/admin/hall-of-champions", {method:"POST", headers:{"content-type":"application/json", ...(authorized ? {authorization:"Bearer demo-admin"} : {})}, body:JSON.stringify(input)});
  const response = await writeChampions(req);
  return { status: response.status, data: await response.json() as {ok?: boolean; code?: string; id?: string} };
}
describe("V3-D2C4B2B Hall of Champions transactional protection", () => {
  it("rejects unauthorized and malformed writes", async () => {
    expect((await callChampions({action:"create",data:championsData()},false)).status).toBe(403);
    expect((await callChampions({action:"create",data:{...championsData(),roster:{playerId}}})).status).toBe(400);
    expect((await callChampions({action:"create",data:{...championsData(),createdAt:1}})).status).toBe(400);
  });
  it("rejects every obsolete nested player position", async () => {
    await marker().set({targetPlayerId:playerId});
    const variants = [championsData(oldId), {...championsData(),finalReport:{homePlayers:[{playerId:oldId}],awayPlayers:[]}}, {...championsData(),finalReport:{homePlayers:[],awayPlayers:[{playerId:` ${oldId} `}]}}];
    for (const data of variants) expect(await callChampions({action:"create",data})).toMatchObject({status:409,data:{code:"STALE_CHAMPIONS_PLAYER"}});
    const found = await db.collection("hallOfChampions").where("seasonId","==",seasonId).get();
    expect(found.empty).toBe(true);
  });
  it("supports normal create, update, removal, and entries without permanent player IDs", async () => {
    const data = {...championsData(),roster:[{firstName:"Legacy",lastName:"Player"},{playerId:"legacy|id"}],finalReport:{homePlayers:[],awayPlayers:[{firstName:"Historical"}]}};
    const created = await callChampions({action:"create",data});
    expect(created.status).toBe(200);
    const id = created.data.id!;
    const ref = championsRef(id);
    await ref.update({legacyMetadata:"preserve"});
    const before = (await ref.get()).data()!;
    expect((await callChampions({action:"update",id,data:championsData()})).status).toBe(200);
    const updated = (await ref.get()).data()!;
    expect(updated.legacyMetadata).toBe("preserve");
    expect(updated.createdAt).toEqual(before.createdAt);
    expect(updated.roster).toEqual([{playerId}]);
    expect((await callChampions({action:"delete",id})).status).toBe(200);
    expect((await ref.get()).exists).toBe(false);
  });
  it("checks retained references on updates and never writes partially", async () => {
    const id = `champ_${randomUUID()}`;
    await marker().set({targetPlayerId:playerId});
    await championsRef(id).set({...championsData(),legacyMetadata:{playerId:oldId}});
    const before = (await championsRef(id).get()).data();
    expect(await callChampions({action:"update",id,data:championsData()})).toMatchObject({status:409,data:{code:"STALE_CHAMPIONS_PLAYER"}});
    expect((await championsRef(id).get()).data()).toEqual(before);
  });
  it("blocks concurrent merge and validates archive owner and token", async () => {
    const lock = db.doc("playerMergeLocks/global");
    await lock.set({token:"merge"});
    expect(await callChampions({action:"create",data:championsData()})).toMatchObject({status:409,data:{code:"PLAYER_MERGE_BUSY"}});
    await lock.delete();
    await archiveRef().set({uid:"other-admin",token:"token",action:"replace"});
    expect(await callChampions({action:"create",data:championsData(),archiveToken:"token"})).toMatchObject({status:409,data:{code:"ARCHIVE_BUSY"}});
    await archiveRef().set({uid:"demo-admin",token:"token",action:"replace"});
    for (const archiveToken of [undefined,"wrong"]) expect(await callChampions({action:"create",data:championsData(),archiveToken})).toMatchObject({status:409,data:{code:"ARCHIVE_BUSY"}});
    expect((await callChampions({action:"create",data:championsData(),archiveToken:"token"})).status).toBe(200);
    await archiveRef().delete();
    expect(await callChampions({action:"archive-delete",id:"any",archiveToken:"token"})).toMatchObject({status:409,data:{code:"ARCHIVE_LOCK_NOT_OWNED"}});
  });
  it("restores exact timestamp values and blocks overwrite and stale snapshots", async () => {
    await archiveRef().set({uid:"demo-admin",token:"token",action:"replace"});
    const id = `champ_${randomUUID()}`;
    const ts = new ClientTimestamp(1700000000,123456000);
    const data = encodeHallOfChampionsData({...championsData(),createdAt:ts,updatedAt:ts,metadata:{at:ts}}, value => value instanceof ClientTimestamp ? {seconds:value.seconds,nanoseconds:value.nanoseconds} : null);
    const input = {action:"archive-restore",id,data,archiveToken:"token"};
    expect((await callChampions(input)).status).toBe(200);
    const stored = (await championsRef(id).get()).data()!;
    expect(stored.createdAt).toEqual(new Timestamp(1700000000,123456000));
    expect(stored.metadata.at).toEqual(stored.createdAt);
    expect(await callChampions(input)).toMatchObject({status:409,data:{code:"CHAMPIONS_EXISTS"}});
    expect((await callChampions({action:"archive-update",id,data:{seasonName:"2026/27"},archiveToken:"token"})).status).toBe(200);
    expect((await championsRef(id).get()).data()?.createdAt).toEqual(stored.createdAt);
    expect((await callChampions({action:"archive-delete",id,archiveToken:"token"})).status).toBe(200);
    await marker().set({targetPlayerId:playerId});
    expect(await callChampions({...input,data:championsData(oldId)})).toMatchObject({status:409,data:{code:"STALE_CHAMPIONS_PLAYER"}});
    expect((await championsRef(id).get()).exists).toBe(false);
    await archiveRef().delete();
  });
});

describe("M04E4E3B - B2 tabellini e premi", () => {
  const scoped = (sid: string, pid: string) => db.doc("individualPlayerSeasonTombstones/sp_" + Buffer.from(JSON.stringify([sid,pid])).toString("base64url"));
  it.each(["regular", "final"] as const)("blocca tabellino %s in ogni slot B2 senza pubblicazione", async phase => {
    await scoped(seasonId, oldId).set({synthetic:true});
    const variants: Array<(r: MatchWizardData) => void> = [
      r=>{r.homePresentPlayerIds.push(oldId);},r=>{r.awayPresentPlayerIds.push(oldId);},
      r=>{r.performances[oldId]=performance(playerId);},r=>{r.performances.other=performance(oldId);},
      r=>{r.goals[0].scorerPlayerId=oldId;},r=>{r.goals[0].assistPlayerId=oldId;},r=>{r.mvpPlayerId=oldId;},
    ];
    for(const alter of variants) {
      const report=makeReport();alter(report);
      for(const action of ["draft","publish"] as const) {
        expect(await call(action,phase,{report})).toMatchObject({status:409,data:{code:"INDIVIDUAL_SEASON_ARCHIVED"}});
        await expectNoPublication(phase);
      }
    }
    const archived=createTemporaryLineupGuestId({teamId:"home",guestId:"archived-"+"a".repeat(64),name:"Demo Archivio",role:"Attaccante"});
    const report=makeReport();report.homePresentPlayerIds.push(archived);report.performances[archived]=performance(archived);
    expect((await call("draft",phase,{report})).status).toBe(200);
  });
  it("blocca correzione foto MVP archiviato e consente dopo ripristino marker", async()=>{
    expect((await call("publish","regular")).status).toBe(200);
    await scoped(seasonId,playerId).set({synthetic:true});
    const payload={expectedVersion:1,expectedMvpPlayerId:playerId,photoUrl:"https://example.test/mvp.jpg"};
    expect(await call("mvp-photo","regular",payload)).toMatchObject({status:409,data:{code:"INDIVIDUAL_SEASON_ARCHIVED"}});
    expect((await reportRef("regular").get()).get("data.mvpPhotoUrl")).toBeUndefined();
    await scoped(seasonId,playerId).delete();
    expect((await call("mvp-photo","regular",payload)).status).toBe(200);
  });
  it("premi B2 bloccati, altra stagione e temporanei autentici consentiti",async()=>{
    await scoped(seasonId,oldId).set({synthetic:true});
    const award=makeAwards();
    award.suggestedMvpPlayerId=oldId;
    expect(await callAwards(award)).toMatchObject({status:409,data:{code:"INDIVIDUAL_SEASON_ARCHIVED"}});
    expect((await awardsRef().get()).exists).toBe(false);
    await scoped("another-season",playerId).set({synthetic:true});
    const corrected=makeAwards();
    corrected.suggestedMvpPlayerId=createTemporaryLineupGuestId({teamId:"home",guestId:"guest",name:"Demo Guest",role:"Difensore"});
    expect((await callAwards(corrected)).status).toBe(200);
  });
});
