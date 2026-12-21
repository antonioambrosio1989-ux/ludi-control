import { readFileSync } from "node:fs";
import { generateKeyPairSync } from "node:crypto";
import assert from "node:assert/strict";
import { beforeAll, beforeEach, afterAll, describe, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { getApps, deleteApp } from "firebase-admin/app";
import { Timestamp, type Firestore, type CollectionReference, type DocumentData } from "firebase-admin/firestore";
import { calendarApplyEmulatorEnabled } from "../src/server/calendar/CalendarReorganizationApplyGate";
import { CALENDAR_APPLY_AUDIT_COLLECTION, calendarApplyDigest } from "../src/server/calendar/CalendarReorganizationApply";
import { readCalendarValidationSnapshot } from "../src/server/calendar/CalendarReorganizationValidationLoader";
import { buildAuthoritativeCalendarInput } from "../src/server/calendar/CalendarReorganizationValidator";
import { calendarValidationBaseline, type CalendarValidationCommand, type CalendarValidationResult } from "../src/services/calendar/CalendarReorganizationValidation";
import type { CalendarAssistedSearchCommand, CalendarAssistedSearchResult } from "../src/services/calendar/CalendarAssistedSearch";
import type { CalendarApplyCommand, CalendarApplyReceipt } from "../src/services/calendar/CalendarReorganizationApply";
import { prepareReorganization, searchReorganization, type ReorganizationPlan } from "../src/services/calendar/LudiCalendarReorganization";
import { groupCalendarMatches } from "../src/services/calendar/CalendarPlacement";
import { mapMatch } from "../src/lib/firestore/mappers/MatchDocumentMapper";
import { makeRoutineScheduleCommand, makeRoutinePublicationCommand, type CalendarRoutineCommand } from "../src/services/calendar/CalendarRoutineOperations";
import { DisciplinaryEngine } from "../src/services/discipline/DisciplinaryEngine";
import { createDisciplinarySuspensionService } from "../src/services/discipline/disciplinarySuspensionCore";
import { mapDisciplinaryRecord, mapDisciplinarySuspension } from "../src/services/discipline/DisciplinaryFirestoreCodec";

// Real route handlers, Admin SDK transactions and Auth emulator; no mocks except Next's server-only marker.
vi.mock("server-only", () => ({}));
const PROJECT = "demo-ludi-calendar-c4";
const FS = "127.0.0.1:18480";
const AUTH = "127.0.0.1:18490";
const seasonId = "c4-season";
const A = CALENDAR_APPLY_AUDIT_COLLECTION;
const teams4 = ["A", "B", "C", "D"];
let db: Firestore;
let validatePost: typeof import("../app/api/admin/calendar-reorganization/validate/route").POST;
let applyPost: typeof import("../app/api/admin/calendar-reorganization/apply/route").POST;
let routinePost: typeof import("../app/api/admin/calendar-reorganization/routine/route").POST;
let searchPost: typeof import("../app/api/admin/calendar-reorganization/search/route").POST;
let admin: { idToken: string; localId: string }, ordinary: { idToken: string; localId: string };
let verifiedEmpty = false;

function guard() {
  assert.equal(process.env.LUDI_C4_ISOLATED, "1");
  assert.equal(process.env.FIREBASE_ADMIN_PROJECT_ID, PROJECT);
  assert.equal(process.env.GCLOUD_PROJECT, PROJECT);
  assert.equal(process.env.GOOGLE_CLOUD_PROJECT, PROJECT);
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, FS);
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, AUTH);
  assert.ok(calendarApplyEmulatorEnabled(process.env), "C4 requires the isolated local demo emulator");
}
async function signUp(label: string) {
  guard();
  const r = await fetch(`http://${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-key`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: `${label}@example.invalid`, password: "Synthetic-only-123!", returnSecureToken: true }),
  });
  assert.ok(r.ok, `Auth emulator signUp: ${r.status}`);
  return await r.json() as { idToken: string; localId: string };
}
async function clearDemo() {
  guard();
  assert.equal(verifiedEmpty, true, "Will not clear an unverified emulator");
  assert.equal(Reflect.get(db, "projectId"), PROJECT);
  // Use the exact same Admin SDK instance as the route handlers (named database "default").
  // The old REST reset addressed "(default)", a different database.
  const roots = await db.listCollections();
  for (const root of roots) {
    await db.recursiveDelete(root);
  }
  const remaining = await db.listCollections();
  assert.deepEqual(remaining.map(c => c.path), [], "Demo reset incomplete: refusing to seed a contaminated scenario");
  console.info(`C4.1-FIX1: isolated demo reset verified (${roots.length} root collections removed)`);
}
beforeAll(async () => {
  guard();
  assert.equal(getApps().length, 0, "Unexpected pre-existing Firebase app");
  vi.stubEnv("FIREBASE_ADMIN_CLIENT_EMAIL", `synthetic@${PROJECT}.iam.gserviceaccount.com`);
  vi.stubEnv("FIREBASE_ADMIN_PRIVATE_KEY", generateKeyPairSync("rsa", { modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } }).privateKey);
  db = (await import("../src/lib/firebaseAdmin")).adminDb;
  assert.equal(Reflect.get(db, "projectId"), PROJECT);
  assert.equal((await db.listCollections()).length, 0, "Demo project must start completely empty; no reset performed");
  verifiedEmpty = true;
  validatePost = (await import("../app/api/admin/calendar-reorganization/validate/route")).POST;
  applyPost = (await import("../app/api/admin/calendar-reorganization/apply/route")).POST;
  routinePost = (await import("../app/api/admin/calendar-reorganization/routine/route")).POST;
  searchPost = (await import("../app/api/admin/calendar-reorganization/search/route")).POST;
  admin = await signUp("c4-admin"); ordinary = await signUp("c4-user");
});
beforeEach(async () => { await clearDemo(); });
afterAll(async () => {
  try { if (db) await db.terminate(); }
  finally { for (const app of getApps()) await deleteApp(app); vi.unstubAllEnvs(); }
});

type Row = { id: string; data: Record<string, unknown> };
function match(id: string, week: number, home: string, away: string, played = true, extra: Record<string, unknown> = {}): Row {
  return { id, data: { seasonId, matchweek: week, matchweekId: `mw${week}`, matchType: "regularSeason",
    homeTeamId: home, awayTeamId: away, date: "2026-10-12", time: "21:30", venue: "Centro Sportivo Ludi",
    status: played ? "played" : "scheduled", published: played,
    ...(played ? { homeScore: 3, awayScore: 2 } : {}), ...extra } };
}
const four = () => [match("ab", 1, "A", "B", true, { arbitraryHistoricalField: { saved: true }, createdAt: new Timestamp(100, 123), updatedAt: new Timestamp(200, 456) }),
  match("cd", 1, "C", "D"), match("ac", 2, "A", "C"), match("bd", 2, "B", "D")];
const six = ["A", "B", "C", "D", "E", "F"];
const sixRows = () => [match("ad", 1, "A", "D"), match("be", 1, "B", "E"), match("cf", 1, "C", "F"),
  match("ae", 2, "A", "E", false), match("bf", 2, "B", "F", false), match("cd", 2, "C", "D", false)];
const draft = (): ReorganizationPlan => ({ moves: [{ matchId: "ab", toMatchweek: 3 }, { matchId: "cd", toMatchweek: 3 }],
  fixtures: [{ matchweek: 1, homeTeamId: "A", awayTeamId: "D" }, { matchweek: 1, homeTeamId: "B", awayTeamId: "C" }], replacedMatchIds: [] });
const swap = (): ReorganizationPlan => ({ moves: [{ matchId: "ab", toMatchweek: 2 }, { matchId: "cd", toMatchweek: 2 }, { matchId: "ac", toMatchweek: 1 }, { matchId: "bd", toMatchweek: 1 }], fixtures: [], replacedMatchIds: [] });
const replacements = (): ReorganizationPlan => ({ moves: [], replacedMatchIds: ["ae", "bf"], fixtures: [
  { matchweek: 2, homeTeamId: "A", awayTeamId: "B" }, { matchweek: 2, homeTeamId: "E", awayTeamId: "F" },
  { matchweek: 3, homeTeamId: "A", awayTeamId: "F" }, { matchweek: 3, homeTeamId: "B", awayTeamId: "C" }, { matchweek: 3, homeTeamId: "D", awayTeamId: "E" },
] });
const record = { seasonId, playerId: "p1", playerName: "Demo Player", teamId: "A", teamName: "A", seasonYellowCards: 2,
  currentYellowCycle: 2, directRedCards: 1, activeSuspensionIds: [], processedSourceMatchIds: ["ab"], lastProcessedMatchweek: 2 };
const served = { seasonId, playerId: "p1", playerName: "Demo Player", teamId: "A", teamName: "A", reason: "directRed",
  sourceMatchId: "ab", sourceMatchweek: 1, servedMatchIds: ["ac"], servedMatchweeks: [2], totalMatches: 1, servedMatches: 1, remainingMatches: 0, status: "completed" };
const historic: Record<string, DocumentData> = {
  "matchReports/ab": { seasonId, matchId: "ab", status: "published", data: { matchweek: 1, homeScore: 3, awayScore: 2, performances: { p1: { yellowCards: 2, directRedCards: 1 } }, mvpPlayerId: "p1" } },
  "matchReports/ab/versions/v1": { data: { matchweek: 1, homeScore: 3, awayScore: 2, photoUrl: "synthetic-photo" } },
  "disciplinaryRecords/p1": record, "disciplinarySuspensions/red": served,
  "officialCommunications/c1": { seasonId, matchweek: 1, status: "published", content: ["red"] },
  "matchweekAwards/a2": { seasonId, matchweek: 2, confirmed: true, topFive: ["p1"] },
  [`seasons/${seasonId}/officialMatchweekClosures/mw2`]: { seasonId, matchweek: 2, status: "closed" },
  "gamesSurvivorEntries/s1": { seasonId, choices: { mw1: { matchweek: 1, matchId: "ab", teamId: "A", points: 10 } } },
  "gamesPredictionRounds/cross": { championshipSeasonId: "other-season", matchweek: 9, selectedMatchIds: ["ab", "other"], competitionMatchIds: { leagueOne: ["ab"], championship: ["other"] }, status: "closed", score: 50 },
  "gamesPredictionSubmissions/s1": { matchIds: ["ab", "other"], score: 50 },
  "galleryAlbums/demo-album": { seasonId, matchId: "ab", cover: "synthetic-cover" },
  "matches/other": { ...match("other", 9, "X", "Y").data, seasonId: "other-season" },
};
async function seed(teams = teams4, rows = four(), withHistory = false) {
  guard(); const batch = db.batch();
  batch.set(db.doc(`admins/${admin.localId}`), { active: true });
  batch.set(db.doc(`seasons/${seasonId}`), { status: "active", format: "single_round_robin" });
  for (const id of teams) {
    batch.set(db.doc(`teams/${id}`), { name: id });
    batch.set(db.doc(`seasons/${seasonId}/teamEntries/${id}`), { teamId: id, seasonId, status: "active" });
  }
  for (const r of rows) batch.set(db.doc(`matches/${r.id}`), r.data);
  if (withHistory) for (const [path, data] of Object.entries(historic)) batch.set(db.doc(path), data);
  await batch.commit();
}
async function validation(plan: ReorganizationPlan, targetMatchweek = 3, includeIncompleteWeeks = false): Promise<CalendarValidationCommand> {
  const c: CalendarValidationCommand = { seasonId, targetMatchweek, includeIncompleteWeeks, baseline: "", plan };
  c.baseline = calendarValidationBaseline(buildAuthoritativeCalendarInput(await readCalendarValidationSnapshot(db, seasonId), c));
  return c;
}
async function call(kind: "validate" | "apply" | "routine" | "search", body: unknown, token: string | null = admin.idToken) {
  const handler = kind === "validate" ? validatePost : kind === "apply" ? applyPost : kind === "routine" ? routinePost : searchPost;
  return handler(new NextRequest(`http://localhost/api/admin/calendar-reorganization/${kind}`, { method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }));
}
async function review(c: CalendarValidationCommand): Promise<CalendarApplyCommand> {
  const r = await call("validate", c); const v = await r.json() as CalendarValidationResult;
  assert.equal(r.status, 200, JSON.stringify(v)); assert.equal(v.status, "valid");
  assert.equal(v.readOnly, true); assert.equal(v.writeEnabled, false); assert.equal(v.applyAvailable, true);
  assert.ok(v.sporting);
  return { validation: c, reviewedSporting: JSON.stringify(v.sporting) };
}
async function apply(c: CalendarApplyCommand): Promise<CalendarApplyReceipt> {
  const r = await call("apply", c); const v = await r.json() as CalendarApplyReceipt;
  assert.equal(r.status, 200, JSON.stringify(v)); assert.equal(v.status, "applied"); return v;
}
// Capture data AND update time. An unexpected historical rewrite with identical data still fails.
type State = Map<string, { data: DocumentData; updated: string }>;
async function state(): Promise<State> {
  const result: State = new Map();
  async function visit(c: CollectionReference) {
    for (const d of (await c.get()).docs) {
      result.set(d.ref.path, { data: d.data(), updated: `${d.updateTime.seconds}:${d.updateTime.nanoseconds}` });
      for (const sub of await d.ref.listCollections()) await visit(sub);
    }
  }
  for (const c of await db.listCollections()) await visit(c);
  return result;
}
function unchangedExcept(before: State, after: State, paths: readonly string[]) {
  const skip = new Set(paths);
  assert.deepEqual(new Map([...after].filter(([p]) => !skip.has(p))), new Map([...before].filter(([p]) => !skip.has(p))));
}
async function refused(c: CalendarApplyCommand, code = 409, message?: RegExp) {
  const before = await state(); const r = await call("apply", c); const body = await r.json();
  assert.equal(r.status, code, JSON.stringify(body)); if (message) assert.match(JSON.stringify(body), message);
  assert.deepEqual(await state(), before, "Rejected operation changed documents");
}
function verifyWrites(before: State, after: State, receipt: CalendarApplyReceipt) {
  const auditPath = `${A}/${receipt.auditId}`;
  const modified = [...receipt.movedMatchIds, ...receipt.removedMatchIds, ...receipt.createdMatchIds].map(id => `matches/${id}`);
  const backupPaths = [...receipt.movedMatchIds, ...receipt.removedMatchIds].map(id => `${auditPath}/matchBackups/${id}`);
  unchangedExcept(before, after, [...modified, auditPath, ...backupPaths]);
  assert.equal(receipt.backups, backupPaths.length); assert.ok(after.has(auditPath));
  assert.equal(after.get(auditPath)!.data.adminUid, admin.localId);
  for (const id of [...receipt.movedMatchIds, ...receipt.removedMatchIds]) {
    assert.deepEqual(after.get(`${auditPath}/matchBackups/${id}`)?.data.before, before.get(`matches/${id}`)?.data);
  }
  for (const id of receipt.removedMatchIds) assert.equal(after.has(`matches/${id}`), false);
}

describe("C4.1 – real Firebase Auth + Firestore transaction", () => {
  it("rejects missing/invalid/ordinary/inactive users and production mode, without writes", async () => {
    await seed(); const v = await validation(draft()); const c = await review(v);
    const before = await state();
    for (const kind of ["validate", "apply"] as const) {
      const body = kind === "validate" ? v : c;
      assert.equal((await call(kind, body, null)).status, 401);
      assert.equal((await call(kind, body, "invalid-token")).status, 401);
      assert.equal((await call(kind, body, ordinary.idToken)).status, 403);
    }
    const previous = process.env.NODE_ENV;
    try { vi.stubEnv("NODE_ENV", "production"); assert.equal((await call("apply", c)).status, 403); }
    finally { vi.stubEnv("NODE_ENV", previous); }
    assert.deepEqual(await state(), before);
    await db.doc(`admins/${admin.localId}`).update({ active: false });
    await refused(c, 403);
  });
  it("manual move of played matches preserves every historical and cross-competition document; validation is read-only", async () => {
    await seed(teams4, four(), true); const before = await state();
    const c = await review(await validation(draft())); assert.deepEqual(await state(), before);
    const r = await apply(c); const after = await state();
    assert.deepEqual(r.movedMatchIds, ["ab", "cd"]); assert.equal(r.createdMatchIds.length, 2);
    verifyWrites(before, after, r);
    for (const id of r.movedMatchIds) assert.deepEqual(after.get(`matches/${id}`)?.data, { ...before.get(`matches/${id}`)?.data, calendarMatchweek: 3 });
    for (const id of r.createdMatchIds) {
      const d = after.get(`matches/${id}`)?.data; assert.ok(d);
      assert.equal(d.matchweek, 3); assert.equal(d.matchweekId, "mw3"); assert.equal(d.calendarMatchweek, 1);
      assert.equal(d.status, "postponed"); assert.equal(d.published, false); assert.equal(d.date, ""); assert.equal(d.time, "");
      assert.ok(!("homeScore" in d)); assert.ok(!("awayScore" in d));
    }
    const matches = (await db.collection("matches").where("seasonId", "==", seasonId).get()).docs.map(d => mapMatch(d.id, d.data()));
    const groups = groupCalendarMatches(matches); assert.deepEqual(groups.get(3)?.map(m => m.id).sort(), ["ab", "cd"]);
    assert.equal(matches.find(m => m.id === "ab")?.matchweek, 1); assert.equal(groups.get(1)?.length, 2);
    assert.equal(matches.length, 6);
    // Run the existing real disciplinary engine against persisted data and sporting week.
    const savedRecord = mapDisciplinaryRecord("p1", after.get("disciplinaryRecords/p1")!.data);
    const savedSuspension = mapDisciplinarySuspension("red", after.get("disciplinarySuspensions/red")!.data);
    const processed = DisciplinaryEngine.processRound({ seasonId, round: { phase: "regularSeason", matchweek: matches.find(m => m.id === "ab")!.matchweek },
      players: [{ playerId: "p1", playerName: "Demo Player", teamId: "A", teamName: "A", sourceMatchId: "ab", yellowCards: 2, directRedCards: 1 }],
      existingRecords: [savedRecord], existingSuspensions: [savedSuspension] });
    assert.deepEqual(processed.updatedRecords, [savedRecord]); assert.deepEqual(processed.newSuspensions, []);
    assert.equal(savedSuspension.status, "completed"); assert.equal(savedSuspension.remainingMatches, 0);
    assert.deepEqual(savedSuspension.servedMatchweeks, [2]); assert.deepEqual(savedSuspension.servedMatchIds, ["ac"]);
  });
  it("pure swap of two completed matchweeks never rewrites reports or historical sporting references", async () => {
    await seed(teams4, four(), true); const before = await state();
    const r = await apply(await review(await validation(swap(), 2))); const after = await state();
    assert.equal(r.movedMatchIds.length, 4); assert.equal(r.createdMatchIds.length, 0); verifyWrites(before, after, r);
    for (const id of r.movedMatchIds) {
      const old = before.get(`matches/${id}`)!.data;
      assert.deepEqual(after.get(`matches/${id}`)!.data, { ...old, calendarMatchweek: old.matchweek === 1 ? 2 : 1 });
    }
  });
  it("reprocessing an already served fixture after a move cannot consume another suspension day", async () => {
    await seed(teams4, four(), true);
    await db.doc("disciplinaryRecords/p2").set({ ...record, playerId: "p2", activeSuspensionIds: ["partial"] });
    await db.doc("disciplinarySuspensions/partial").set({ ...served, playerId: "p2", totalMatches: 2, remainingMatches: 1, status: "active" });
    await apply(await review(await validation(swap(), 2)));
    const before = await state();
    const service = createDisciplinarySuspensionService({
      async getRecordsBySeason(id) { return (await db.collection("disciplinaryRecords").where("seasonId", "==", id).get()).docs.map(d => mapDisciplinaryRecord(d.id, d.data())); },
      async getActiveSuspensionsBySeason(id) { return (await db.collection("disciplinarySuspensions").where("seasonId", "==", id).get()).docs.filter(d => d.data().status === "active").map(d => mapDisciplinarySuspension(d.id, d.data())); },
      async updateSuspension() { assert.fail("A historical fixture must not consume another suspension day"); },
      async upsertRecord() { assert.fail("A historical fixture must not modify the disciplinary record"); },
    });
    const raw = await db.doc("matches/ac").get(); const m = mapMatch(raw.id, raw.data()!);
    assert.equal(m.matchweek, 2); assert.equal(m.calendarMatchweek, 1);
    const result = await service.serveForMatch({ seasonId, matchId: m.id, matchweek: m.matchweek, playedTeamIds: [String(m.homeTeamId), String(m.awayTeamId)] });
    assert.deepEqual(result, { servedSuspensionIds: [], completedSuspensionIds: [], resetYellowCyclePlayerIds: [] });
    assert.deepEqual(await state(), before);
  });
  it("saves an assisted search proposal through the same actual routes", async () => {
    await seed(); const before = await state(); const c = await validation(draft());
    const model = prepareReorganization(buildAuthoritativeCalendarInput(await readCalendarValidationSnapshot(db, seasonId), c));
    const solution = searchReorganization(model, { maxMoves: 5, maxMs: 10000, maxNodes: 1_000_000 });
    assert.ok(solution.plan); assert.equal(solution.minimumChangesProven, true);
    const r = await apply(await review(await validation(solution.plan))); const after = await state();
    assert.equal(r.createdMatchIds.length, 2); assert.equal(r.movedMatchIds.length, 0); verifyWrites(before, after, r);
  });
  it("replaces only verified unpublished future fixtures, preserving original backups", async () => {
    await seed(six, sixRows()); const before = await state();
    const r = await apply(await review(await validation(replacements()))); const after = await state();
    assert.deepEqual(r.removedMatchIds, ["ae", "bf"]); assert.equal(r.createdMatchIds.length, 5); verifyWrites(before, after, r);
    for (const id of r.createdMatchIds) {
      const m = after.get(`matches/${id}`)!.data;
      assert.ok(m.matchweek > 1); assert.equal(m.status, "postponed"); assert.equal(m.published, false);
    }
  });
  it("replays a duplicate request without any additional document or timestamp updates", async () => {
    await seed(); const c = await review(await validation(draft())); const r = await apply(c); const after = await state();
    assert.deepEqual(await apply(c), { ...r, replayed: true }); assert.deepEqual(await state(), after);
    await db.doc(`admins/${admin.localId}`).update({ active: false }); await refused(c, 403);
  });
  it("two incompatible concurrent proposals from the same baseline cannot both commit", async () => {
    await seed(); const c1 = await review(await validation(draft())); const c2 = await review(await validation(swap(), 2));
    const before = await state();
    const responses = await Promise.all([call("apply", c1), call("apply", c2)]);
    const bodies = await Promise.all(responses.map(r => r.json()));
    const winners = responses.map((r, i) => r.status === 200 ? i : -1).filter(i => i >= 0);
    assert.equal(winners.length, 1, JSON.stringify(bodies)); const winner = winners[0]; const loser = 1 - winner;
    assert.ok([409, 503].includes(responses[loser].status), JSON.stringify(bodies[loser]));
    const after = await state(); verifyWrites(before, after, bodies[winner] as CalendarApplyReceipt);
    assert.equal((await db.collection(A).get()).size, 1);
    await refused([c1, c2][loser], 409, /stale|corrispondono/);
  });
  it("rejects stale score changes made after review", async () => {
    await seed(); const c = await review(await validation(draft())); await db.doc("matches/ab").update({ homeScore: 4 });
    await refused(c, 409, /stale|corrispondono/);
  });
  it("rejects changed sporting projection after review even if matches are unchanged", async () => {
    await seed(); const c = await review(await validation(swap(), 2));
    await db.doc("disciplinaryRecords/new").set({ seasonId, lastProcessedMatchweek: 3, processedSourceMatchIds: ["ab"] });
    await refused(c, 409, /proiezione sportiva è cambiata/);
  });
  it("blocks real LIVE and publication locks created after review", async () => {
    await seed(); const c = await review(await validation(draft()));
    await db.doc("liveCenterState/global").set({ active: true }); await refused(c, 409, /LIVE/);
    await db.doc("liveCenterState/global").delete();
    await db.doc("matchPublicationLocks/guard").set({ active: true }); await refused(c, 409, /tabellini/);
  });
  it("blocks late references in gallery and intercompetition Prediction for a replacement", async () => {
    await seed(six, sixRows()); const c = await review(await validation(replacements()));
    await db.doc("galleryAlbums/late").set({ seasonId, matchId: "ae" }); await refused(c, 409, /riferimenti/);
    await db.doc("galleryAlbums/late").delete();
    await db.doc("gamesPredictionRounds/late").set({ championshipSeasonId: "different-season", matchweek: 8, selectedMatchIds: ["ae"], competitionMatchIds: { other: ["ae"] }, status: "open" });
    await refused(c, 409, /Sostituzione/);
  });
  it("rolls back real Firestore transaction including audit and backups on create collision", async () => {
    await seed(); const c = await review(await validation(draft()));
    const id = `reorg-${calendarApplyDigest(admin.localId, c)}-1`;
    // Collision outside the selected season, so structural validation still succeeds and tx.create fails at commit.
    await db.doc(`matches/${id}`).set({ seasonId: "other-season", marker: "must not change" });
    const before = await state(); await refused(c, 503);
    assert.deepEqual(await state(), before); assert.equal((await db.collection(A).get()).size, 0);
  });
  it("blocks a structurally valid but sportingly impossible structural proposal via the original validation route", async () => {
    const rows: Row[] = [];
    for (let week = 0; week < 3; week++) for (let i = 0; i < 3; i++) rows.push(match(`${week + 1}-${i}`, week + 1, six[i], six[3 + (i + week) % 3], week < 2));
    await seed(six, rows); const before = await state(); const c = await validation(replacements(), 4);
    const solution = searchReorganization(prepareReorganization(buildAuthoritativeCalendarInput(await readCalendarValidationSnapshot(db, seasonId), c)), { maxMoves: 5, maxMs: 10000, maxNodes: 1_000_000 });
    assert.ok(solution.plan); assert.equal(solution.minimumChangesProven, true);
    const r = await call("validate", await validation(solution.plan, 4)); const body = await r.json();
    assert.equal(r.status, 409, JSON.stringify(body)); assert.equal(body.status, "blocked");
    assert.match(JSON.stringify(body), /giornate sportive future/); assert.deepEqual(await state(), before);
  });
});

// C4.2A scenarios share the same verified database reset and real Auth/Firestore route handlers.
async function readRoutineMatches() {
  return (await db.collection("matches").where("seasonId", "==", seasonId).get()).docs.map(doc => mapMatch(doc.id, doc.data()));
}
const slot = { status: "scheduled" as const, date: "2026-12-21", time: "20:30", venue: "Centro Sportivo Ludi" };
async function routineSchedule(id: string, input = slot) {
  const row = (await readRoutineMatches()).find(m => m.id === id); assert.ok(row);
  return makeRoutineScheduleCommand(row, input);
}
async function routinePublication(week: number) { return makeRoutinePublicationCommand(seasonId, week, await readRoutineMatches()); }
async function savedRoutine(c: CalendarRoutineCommand, ids: string[]) {
  const response = await call("routine", c); const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body)); assert.equal(body.status, "saved");
  assert.deepEqual([...body.changedMatchIds].sort(), [...ids].sort());
}
async function refusedRoutine(c: CalendarRoutineCommand, expected = 409, message?: RegExp) {
  const before = await state(); const r = await call("routine", c); const body = await r.json();
  assert.equal(r.status, expected, JSON.stringify(body)); if (message) assert.match(JSON.stringify(body), message);
  assert.deepEqual(await state(), before, "Rejected routine operation changed documents");
}
const pendingRows = (extra: Record<string, unknown> = {}) => [
  match("ab", 1, "A", "B", true, { calendarMatchweek: 3 }),
  match("cd", 3, "C", "D", false, extra),
  match("ac", 2, "A", "C"), match("bd", 2, "B", "D"),
];
function withoutUpdatedAt(data: DocumentData) { const result = { ...data }; delete result.updatedAt; return result; }

describe("C4.2A – real program and publication after reorganization", () => {
  it("schedules and publishes newly created fixtures by organizational week after a real reorganization", async () => {
    await seed(teams4, four(), true);
    const r = await apply(await review(await validation(draft())));
    assert.equal(r.createdMatchIds.length, 2);
    for (const id of r.createdMatchIds) {
      const before = await state(); const m = before.get(`matches/${id}`)!.data;
      assert.equal(m.matchweek, 3); assert.equal(m.calendarMatchweek, 1);
      await savedRoutine(await routineSchedule(id), [id]);
      const after = await state(); unchangedExcept(before, after, [`matches/${id}`]);
      assert.deepEqual(withoutUpdatedAt(after.get(`matches/${id}`)!.data), withoutUpdatedAt({ ...m, ...slot }));
    }
    const before = await state(); await savedRoutine(await routinePublication(1), r.createdMatchIds); const after = await state();
    unchangedExcept(before, after, r.createdMatchIds.map(id => `matches/${id}`));
    for (const id of r.createdMatchIds) assert.deepEqual(withoutUpdatedAt(after.get(`matches/${id}`)!.data), withoutUpdatedAt({ ...before.get(`matches/${id}`)!.data, published: true }));
    await savedRoutine(await routinePublication(1), []); assert.deepEqual(await state(), after);
  });
  it("publishes only unpublished fixtures in a mixed organizational matchweek, with no rewrite of old games", async () => {
    await seed(teams4, pendingRows()); const before = await state();
    await savedRoutine(await routinePublication(3), ["cd"]); const after = await state();
    unchangedExcept(before, after, ["matches/cd"]);
    assert.deepEqual(withoutUpdatedAt(after.get("matches/cd")!.data), withoutUpdatedAt({ ...before.get("matches/cd")!.data, published: true }));
    assert.deepEqual(after.get("matches/ab"), before.get("matches/ab"));
  });
  it("rejects stale date and placement snapshots without writes", async () => {
    await seed(teams4, pendingRows()); const c = await routineSchedule("cd");
    await db.doc("matches/cd").update({ date: "2026-12-22" }); await refusedRoutine(c, 409, /Calendario cambiato/);
    const pub = await routinePublication(3); await db.doc("matches/cd").update({ calendarMatchweek: 4 });
    await refusedRoutine(pub, 409, /Calendario cambiato/);
  });
  it("rejects a pending-looking match with a historical report or a served suspension", async () => {
    await seed(teams4, pendingRows()); const c = await routineSchedule("cd");
    await db.doc("matchReports/cd").set({ seasonId, matchId: "cd", status: "published", data: { status: "played", matchweek: 3 } });
    await refusedRoutine(c, 409, /Tabellino/); await db.doc("matchReports/cd").delete();
    await db.doc("disciplinarySuspensions/late").set({ seasonId, sourceMatchId: "ab", servedMatchIds: ["cd"], servedMatchweeks: [3] });
    await refusedRoutine(c, 409, /disciplinari/);
  });
  it("reschedules a postponed report without rewriting it, and preserves date/time on subsequent postponement", async () => {
    await seed(teams4, pendingRows({ status: "postponed", published: true }));
    await db.doc("matchReports/cd").set({ seasonId, matchId: "cd", status: "published", data: { status: "postponed", matchweek: 3 } });
    const before = await state(); await savedRoutine(await routineSchedule("cd"), ["cd"]); const after = await state();
    unchangedExcept(before, after, ["matches/cd"]);
    const row = (await readRoutineMatches()).find(m => m.id === "cd")!;
    await savedRoutine(makeRoutineScheduleCommand(row, { status: "postponed", date: "2026-12-28", time: "22:30", venue: row.venue }), ["cd"]);
    const final = await state(); unchangedExcept(after, final, ["matches/cd"]);
    assert.deepEqual(withoutUpdatedAt(final.get("matches/cd")!.data), withoutUpdatedAt({ ...after.get("matches/cd")!.data, status: "postponed" }));
  });
  it("enforces real Auth, active admin and the demo-only write gate", async () => {
    await seed(teams4, pendingRows()); const c = await routineSchedule("cd"); const before = await state();
    assert.equal((await call("routine", c, null)).status, 401);
    assert.equal((await call("routine", c, ordinary.idToken)).status, 403);
    const previous = process.env.NODE_ENV;
    try { vi.stubEnv("NODE_ENV", "production"); assert.equal((await call("routine", c)).status, 403); }
    finally { vi.stubEnv("NODE_ENV", previous); }
    assert.deepEqual(await state(), before);
    await db.doc(`admins/${admin.localId}`).update({ active: false }); await refusedRoutine(c, 403);
  });
  it("blocks newly acquired LIVE and report publication locks", async () => {
    await seed(teams4, pendingRows()); const c = await routineSchedule("cd");
    await db.doc("liveCenterState/global").set({ active: true }); await refusedRoutine(c, 409, /LIVE/);
    await db.doc("liveCenterState/global").delete(); await db.doc("matchPublicationLocks/guard").set({ active: true });
    await refusedRoutine(c, 409, /tabellini/);
  });
  it("blocks a changed cross-competition Prediction deadline but allows a later unaffected kickoff", async () => {
    await seed(teams4, pendingRows({ published: true }));
    await db.doc("matches/foreign").set({ ...match("foreign", 8, "X", "Y", false, { published: true, time: "21:00" }).data, seasonId: "other-season" });
    await db.doc("gamesPredictionRounds/cross").set({ championshipSeasonId: "other-season", matchweek: 8, selectedMatchIds: ["foreign", "cd"], status: "published" });
    await refusedRoutine(await routineSchedule("cd", { ...slot, date: "2026-10-12", time: "20:30" }), 409, /scadenza Prediction/);
    const before = await state(); await savedRoutine(await routineSchedule("cd", { ...slot, date: "2026-10-12", time: "22:30" }), ["cd"]);
    unchangedExcept(before, await state(), ["matches/cd"]);
  });
  it("permits partial sporting-week publication for an empty Survivor edition without changing its config", async () => {
    await seed(teams4, [...pendingRows(), match("future-ab", 3, "A", "B", false, { calendarMatchweek: 4 })]);
    await db.doc("gamesSurvivorConfigs/demo").set({ seasonId, status: "active" });
    const before = await state();
    await savedRoutine(await routinePublication(3), ["cd"]);
    unchangedExcept(before, await state(), ["matches/cd"]);
  });
  it("preserves legacy Survivor with existing entries, including entries without seasonId", async () => {
    for (const entry of [{ seasonId, choices: {} }, { choices: {} }]) {
      await seed(teams4, [...pendingRows(), match("future-ab", 3, "A", "B", false, { calendarMatchweek: 4 })]);
      await db.doc("gamesSurvivorConfigs/demo").set({ seasonId, status: "active" });
      await db.doc(`gamesSurvivorEntries/demo_${seasonId}_player`).set(entry);
      await refusedRoutine(await routinePublication(3), 409, /Survivor incompleto/);
    }
  });
  it("allows publication independently of an already frozen weekly Survivor edition", async () => {
    await seed(teams4, [...pendingRows(), match("future-ab", 3, "A", "B", false, { calendarMatchweek: 4 })]);
    await db.doc("gamesSurvivorConfigs/demo").set({ seasonId, status: "active", weeklyState: {
      seasonId, startDate: "2026-01-05", legacyRounds: [], rounds: [],
    } });
    await db.doc(`gamesSurvivorEntries/demo_${seasonId}_player`).set({ seasonId, choices: {} });
    const before = await state();
    await savedRoutine(await routinePublication(3), ["cd"]);
    unchangedExcept(before, await state(), ["matches/cd"]);
  });
  it("rejects late publication after a sporting week has been processed", async () => {
    await seed(teams4, pendingRows()); await db.doc(`seasons/${seasonId}/officialMatchweekClosures/mw4`).set({ matchweek: 4, status: "closed" });
    await refusedRoutine(await routinePublication(3), 409, /retroattiva/);
  });
  it("never partially publishes a mixed group when another fixture has historical evidence", async () => {
    await seed(teams4, [match("ab", 3, "A", "B", false, { calendarMatchweek: 4 }), match("cd", 3, "C", "D", false, { calendarMatchweek: 4 })]);
    await db.doc("matchReports/cd").set({ seasonId, matchId: "cd", status: "published", data: { status: "played" } });
    await refusedRoutine(await routinePublication(4), 409, /Tabellino/);
  });
  it("two different concurrent edits from the same baseline cannot both commit", async () => {
    await seed(teams4, pendingRows());
    const first = await routineSchedule("cd", { ...slot, time: "20:30" });
    const second = await routineSchedule("cd", { ...slot, time: "22:30" });
    const before = await state(); const responses = await Promise.all([call("routine", first), call("routine", second)]);
    const codes = responses.map(response => response.status); assert.equal(codes.filter(code => code === 200).length, 1, JSON.stringify(codes));
    assert.ok(codes.some(code => code === 409 || code === 503), JSON.stringify(codes));
    const after = await state(); unchangedExcept(before, after, ["matches/cd"]);
    assert.ok(["20:30", "22:30"].includes(after.get("matches/cd")!.data.time));
  });
});


// C4.2B: use the real admin route and read-only Firestore transaction, never a mocked SDK.
const emptyPlan = (): ReorganizationPlan => ({ moves: [], fixtures: [], replacedMatchIds: [] });
async function assistedCommand(target = 3, includeIncompleteWeeks = false, allowReplacements = true): Promise<CalendarAssistedSearchCommand> {
  const v = await validation(emptyPlan(), target, includeIncompleteWeeks);
  return { seasonId: v.seasonId, targetMatchweek: v.targetMatchweek, includeIncompleteWeeks: v.includeIncompleteWeeks,
    baseline: v.baseline, allowReplacements, deep: false };
}
async function assisted(c: CalendarAssistedSearchCommand, expected = 200): Promise<CalendarAssistedSearchResult> {
  const response = await call("search", c); const result = await response.json() as CalendarAssistedSearchResult;
  assert.equal(response.status, expected, JSON.stringify(result)); assert.equal(result.readOnly, true); assert.equal(result.writeEnabled, false);
  return result;
}
const earlierOverride = () => [match("ac",1,"A","C"),match("be",1,"B","E"),match("df",1,"D","F"),match("ab",2,"A","B",false,{calendarMatchweek:3}),match("cd",2,"C","D",false)];
const referenceRows = () => [match("BD",1,"D","B"),match("AE",1,"E","A"),match("CF",1,"C","F"),match("AB",3,"A","B",false),match("DF",3,"F","D",false),match("CE",3,"C","E",false),match("EF",4,"F","E",false),match("CD",4,"C","D",false)];

describe("C4.2B – real Auth + Firestore assisted sporting search", () => {
  it("rejects missing, invalid, ordinary and inactive administrator tokens and extra request fields without writing", async () => {
    await seed(); const c = await assistedCommand(); const before = await state();
    assert.equal((await call("search",c,null)).status,401); assert.equal((await call("search",c,"invalid-token")).status,401);
    assert.equal((await call("search",c,ordinary.idToken)).status,403); assert.equal((await call("search",{...c,plan:emptyPlan()})).status,400);
    assert.deepEqual(await state(),before);
    await db.doc(`admins/${admin.localId}`).update({active:false}); const inactive = await state();
    assert.equal((await call("search",c)).status,403); assert.deepEqual(await state(),inactive);
  });
  it("returns the minimum permissible alternative after zero-move sporting proposals fail, then saves only after separate review", async () => {
    await seed(six,earlierOverride()); const c=await assistedCommand(3,true); const before=await state();
    const structural=searchReorganization(prepareReorganization(buildAuthoritativeCalendarInput(await readCalendarValidationSnapshot(db,seasonId),c)),{maxMs:10000,maxNodes:1_000_000,maxMoves:5});
    assert.ok(structural.plan); assert.equal(structural.plan.moves.length+structural.plan.replacedMatchIds.length,0);
    const invalid=await call("validate",await validation(structural.plan,3,true)); assert.equal(invalid.status,409);
    const r=await assisted(c);assert.equal(r.status,"found");assert.ok(r.search?.plan);assert.ok(r.rejectedCandidates>0);assert.equal(r.search.minimumChangesProven,true);
    assert.deepEqual(r.search.plan.moves,[{matchId:"ab",toMatchweek:2}]);assert.deepEqual(r.search.plan.replacedMatchIds,[]);assert.deepEqual(await state(),before);
    const reviewed=await review(await validation(r.search.plan,3,true));assert.deepEqual(await state(),before);
    const receipt=await apply(reviewed); const after=await state();verifyWrites(before,after,receipt);
    assert.deepEqual(receipt.movedMatchIds,["ab"]);assert.equal(receipt.createdMatchIds.length,4);
    assert.deepEqual(after.get("matches/ab")?.data,{...before.get("matches/ab")?.data,calendarMatchweek:2});
  });
  it("reads actual gallery and Prediction references, excludes linked replacements and returns a different valid minimum", async () => {
    await seed(six,referenceRows()); const c=await assistedCommand(4,true);const baseline=await state();
    const first=await assisted(c);assert.equal(first.status,"found");assert.deepEqual(first.search?.plan?.replacedMatchIds,["CD"]);assert.deepEqual(await state(),baseline);
    await db.doc("galleryAlbums/late").set({seasonId,matchId:"CD"});const linked=await state();
    const second=await assisted(c);assert.equal(second.status,"found");assert.ok(second.search?.plan);assert.deepEqual(second.search.plan.replacedMatchIds,["EF"]);assert.equal(second.search.minimumChangesProven,true);assert.ok(second.rejectedCandidates>0);
    await review(await validation(second.search.plan,4,true));assert.deepEqual(await state(),linked);
    // Prediction references from another competition also disqualify an unpublished candidate.
    await db.doc("gamesPredictionSubmissions/cross").set({seasonId:"other-season",matchIds:["EF"],score:0});const protectedState=await state();
    const third=await assisted(c);if(third.status==="found"){assert.ok(third.search?.plan);assert.ok(!third.search.plan.replacedMatchIds.some(id=>id==="CD"||id==="EF"));await review(await validation(third.search.plan,4,true));}else assert.equal(third.status,"none");
    assert.deepEqual(await state(),protectedState);
  });
  it("does not return an inadmissible structural proposal when future sporting rounds cannot be completed", async () => {
    const rows: Row[]=[];for(let week=0;week<3;week++)for(let i=0;i<3;i++)rows.push(match(`${week+1}-${i}`,week+1,six[i],six[3+(i+week)%3],week<2));
    await seed(six,rows);const c=await assistedCommand(4);const before=await state();const r=await assisted(c);
    assert.equal(r.status,"none");assert.equal(r.search?.plan,null);assert.ok(r.rejectedCandidates>0);assert.equal(r.search?.minimumChangesProven,false);assert.deepEqual(await state(),before);
  });
  it("blocks stale calendar snapshots and live or publication guards without returning a proposal", async () => {
    await seed();const c=await assistedCommand();await db.doc("matches/ab").update({homeScore:9});const stale=await state();
    assert.equal((await assisted(c,409)).status,"stale");assert.deepEqual(await state(),stale);
    const fresh=await assistedCommand();await db.doc("liveCenterState/global").set({active:true});const live=await state();
    const a=await assisted(fresh,409);assert.equal(a.status,"blocked");assert.equal(a.search,undefined);assert.deepEqual(await state(),live);
    await db.doc("liveCenterState/global").delete();await db.doc("matchPublicationLocks/guard").set({active:true});const locked=await state();
    assert.equal((await assisted(fresh,409)).status,"blocked");assert.deepEqual(await state(),locked);
  });
  it("keeps the existing read-only review and write-time freshness checks mandatory after assisted search", async () => {
    await seed();const c=await assistedCommand();const initial=await state();const r=await assisted(c);assert.equal(r.status,"found");assert.ok(r.search?.plan);assert.deepEqual(await state(),initial);
    const reviewed=await review(await validation(r.search.plan));await db.doc("disciplinaryRecords/late").set({seasonId,lastProcessedMatchweek:3,processedSourceMatchIds:["ab"]});
    await refused(reviewed,409);const after=await state();assert.equal(after.size,initial.size+1);unchangedExcept(initial,after,["disciplinaryRecords/late"]);
  });
});


describe("FINAL.2 – production opt-in cannot authorize the actual demo SDK database", () => {
  it("denies apply and routine routes when the runtime claims production but the SDK is still demo, without writes", async () => {
    await seed(); const v = await validation(draft()); const c = await review(v);
    const before = await state();
    const claims: Record<string, string | undefined> = { NODE_ENV: "production", VERCEL: "1", VERCEL_ENV: "production", VERCEL_TARGET_ENV: "production",
      LUDI_CALENDAR_REORGANIZATION_PRODUCTION_WRITE: "1", FIREBASE_ADMIN_PROJECT_ID: "ludi-os", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "ludi-os",
      GCLOUD_PROJECT: "ludi-os", GOOGLE_CLOUD_PROJECT: "ludi-os", FIRESTORE_EMULATOR_HOST: undefined, FIREBASE_AUTH_EMULATOR_HOST: undefined,
      FIREBASE_EMULATOR_HUB: undefined, NEXT_PUBLIC_USE_FIREBASE_EMULATORS: "false", LUDI_C4_ISOLATED: undefined,
      LUDI_CALENDAR_REORGANIZATION_EMULATOR_WRITE: undefined };
    const previous = Object.fromEntries(Object.keys(claims).map(key => [key, process.env[key]]));
    try {
      for (const [key, value] of Object.entries(claims)) vi.stubEnv(key, value);
      // Both endpoints must reject before attempting Auth or a Firestore write.
      assert.equal((await call("apply", c, null)).status, 403);
      assert.equal((await call("routine", {}, null)).status, 403);
    } finally { for (const [key, value] of Object.entries(previous)) vi.stubEnv(key, value); }
    guard(); assert.deepEqual(await state(), before);
  });
});

describe("Calendar recovery final - full League One proposal", () => {
  it("writes only moves and new fixtures; historical awards and communications remain byte-for-byte unchanged", async () => {
    const data = JSON.parse(readFileSync("tests/fixtures/ludi-league-one-recovery.json","utf8"));
    const team = (name: string) => "team-" + data.activeTeams.indexOf(name);
    const rows: Row[] = data.seasonMatches.map((m: {id:string;home:string;away:string;sportingWeek:number;calendarWeek:number;status:string;published:boolean}) => ({
      id:m.id,data:{seasonId,matchType:"regularSeason",date:"2026-12-01",time:"21:30",venue:"Ludi",status:m.status,published:m.published,
        matchweek:m.sportingWeek,matchweekId:"mw"+m.sportingWeek,calendarMatchweek:m.calendarWeek,homeTeamId:team(m.home),awayTeamId:team(m.away)}
    }));
    await seed(data.activeTeams.map((n:string)=>team(n)),rows);
    await db.doc("matchweekAwards/historic12").set({seasonId,matchweek:12,status:"published",topFiveConfirmed:true,confirmedMvpPlayerId:"old-player"});
    await db.doc("officialCommunications/historic11").set({seasonId,matchweek:11,status:"published",title:"Historic"});
    const before=await state();
    const plan: ReorganizationPlan = {moves:data.moves.map((m:{matchId:string;toCalendarWeek:number})=>({matchId:m.matchId,toMatchweek:m.toCalendarWeek})),
      fixtures:data.newFixtures.map((m:{home:string;away:string;calendarWeek:number})=>({matchweek:m.calendarWeek,homeTeamId:team(m.home),awayTeamId:team(m.away)})),replacedMatchIds:[]};
    const c=await review(await validation(plan,13,true));
    const receipt=await apply(c); const after=await state();
    verifyWrites(before,after,receipt);
    assert.equal(receipt.movedMatchIds.length,5);assert.equal(receipt.createdMatchIds.length,8);
    assert.equal((await db.collection("matches").get()).size,91);
    for(const id of receipt.movedMatchIds) {
      const expected=plan.moves.find(m=>m.matchId===id)!;
      assert.deepEqual(after.get("matches/"+id)?.data,{...before.get("matches/"+id)?.data,calendarMatchweek:expected.toMatchweek});
    }
    const created=receipt.createdMatchIds.filter(id=>after.get("matches/"+id)?.data.calendarMatchweek===11);
    assert.equal(created.length,2);
    for(const id of created) {
      assert.equal(after.get("matches/"+id)?.data.calendarRecovery,true);
      assert.equal(after.get("matches/"+id)?.data.published,false);
    }
    await savedRoutine(await routinePublication(11),created);
    for(const id of created) {
      const row = (await state()).get("matches/"+id)?.data;
      assert.ok(row);
      assert.deepEqual(withoutUpdatedAt(row),withoutUpdatedAt({...after.get("matches/"+id)?.data,published:true}));
      await savedRoutine(await routineSchedule(id),[id]);
      const scheduled = (await state()).get("matches/"+id)?.data;
      assert.equal(scheduled?.published,true);
      assert.equal(scheduled?.status,"scheduled");
      assert.equal(scheduled?.calendarMatchweek,row?.calendarMatchweek);
      assert.equal(scheduled?.matchweek,row?.matchweek);
    }
    assert.deepEqual((await state()).get("matchweekAwards/historic12"),before.get("matchweekAwards/historic12"));
    assert.deepEqual((await state()).get("officialCommunications/historic11"),before.get("officialCommunications/historic11"));
  }, 90000);
});
