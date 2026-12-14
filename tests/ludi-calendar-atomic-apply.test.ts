import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { calendarValidationBaseline, type CalendarValidationCommand } from "../src/services/calendar/CalendarReorganizationValidation";
import { parseCalendarApplyCommand, type CalendarApplyCommand } from "../src/services/calendar/CalendarReorganizationApply";
import type { ReorganizationPlan } from "../src/services/calendar/LudiCalendarReorganization";
import { prepareReorganization } from "../src/services/calendar/LudiCalendarReorganization";
import { buildAuthoritativeCalendarInput, type CalendarRow } from "../src/server/calendar/CalendarReorganizationValidator";
import { SPORTING_COLLECTIONS, validateProtectedCalendar, type CalendarSportingEvidence, type ProtectedCalendarSnapshot } from "../src/server/calendar/CalendarSportingProtection";
import { applyCalendarReorganization, buildCalendarApplyWriteSet, calendarApplyDigest, CalendarApplyRejected, MAX_APPLY_CHANGES, type CalendarApplyStore, type CalendarApplyTransaction, type CalendarApplyAudit, type CalendarApplyBackup } from "../src/server/calendar/CalendarReorganizationApply";
import { calendarApplyEmulatorEnabled } from "../src/server/calendar/CalendarReorganizationApplyGate";
import { handleCalendarApply } from "../src/server/calendar/CalendarReorganizationApplyHttp";

const seasonId = "demo-season";
const uid = "admin-1";
const teams4 = ["A", "B", "C", "D"];
const row = (id: string, matchweek: number, homeTeamId: string, awayTeamId: string, patch: Record<string, unknown> = {}): CalendarRow => ({ id, data: {
  seasonId, matchweek, matchweekId: `mw${matchweek}`, matchType: "regularSeason", homeTeamId, awayTeamId,
  date: "2026-10-12", time: "21:30", venue: "Centro Sportivo Ludi", status: "played", published: true,
  homeScore: 3, awayScore: 2, ...patch,
} });
const future = { status: "scheduled", published: false, homeScore: undefined, awayScore: undefined };
const evidence = (): CalendarSportingEvidence => ({ version: "sporting-v1", activeOperations: [],
  rows: Object.fromEntries(SPORTING_COLLECTIONS.map(key => [key, []])) as unknown as CalendarSportingEvidence["rows"], predictionRounds: [], replacementReferences: {} });
const base = (teams = teams4): ProtectedCalendarSnapshot => ({ seasonId, season: { status: "active" }, competition: undefined,
  teamEntries: teams.map(id => ({ id, data: { teamId: id, seasonId, status: "active" } })), teams: teams.map(id => ({ id, data: { name: id } })), withdrawals: [],
  matches: [row("ab", 1, "A", "B", { arbitraryHistoricalField: { saved: true }, createdAt: { seconds: 1 }, updatedAt: { seconds: 2 } }), row("cd", 1, "C", "D"), row("ac", 2, "A", "C"), row("bd", 2, "B", "D")], sporting: evidence() });
const draft = (): ReorganizationPlan => ({ moves: [{ matchId: "ab", toMatchweek: 3 }, { matchId: "cd", toMatchweek: 3 }], fixtures: [{ matchweek: 1, homeTeamId: "A", awayTeamId: "D" }, { matchweek: 1, homeTeamId: "B", awayTeamId: "C" }], replacedMatchIds: [] });
const swap = (): ReorganizationPlan => ({ moves: [{ matchId: "ab", toMatchweek: 2 }, { matchId: "cd", toMatchweek: 2 }, { matchId: "ac", toMatchweek: 1 }, { matchId: "bd", toMatchweek: 1 }], fixtures: [], replacedMatchIds: [] });
function command(s: ProtectedCalendarSnapshot, plan = draft(), targetMatchweek = 3): CalendarApplyCommand {
  const c: CalendarValidationCommand = { seasonId, targetMatchweek, plan, includeIncompleteWeeks: false, baseline: "" };
  c.baseline = calendarValidationBaseline(buildAuthoritativeCalendarInput(s, c));
  const result = validateProtectedCalendar(s, c);
  assert.equal(result.status, "valid", result.issues.join(" ")); assert.ok(result.sporting);
  return { validation: c, reviewedSporting: JSON.stringify(result.sporting) };
}
function replacementCase() {
  const s = base(["A", "B", "C", "D", "E", "F"]);
  s.matches = [row("ad", 1, "A", "D"), row("be", 1, "B", "E"), row("cf", 1, "C", "F"),
    row("ae", 2, "A", "E", future), row("bf", 2, "B", "F", future), row("cd", 2, "C", "D", future)];
  s.sporting = { ...s.sporting!, replacementReferences: { ae: [], bf: [] } };
  const plan: ReorganizationPlan = { moves: [], replacedMatchIds: ["ae", "bf"], fixtures: [
    { matchweek: 2, homeTeamId: "A", awayTeamId: "B" }, { matchweek: 2, homeTeamId: "E", awayTeamId: "F" },
    { matchweek: 3, homeTeamId: "A", awayTeamId: "F" }, { matchweek: 3, homeTeamId: "B", awayTeamId: "C" }, { matchweek: 3, homeTeamId: "D", awayTeamId: "E" },
  ] };
  return { s, c: command(s, plan, 3) };
}

/** In-memory atomic store. No Firebase SDK or project is contacted in this suite. */
class FakeStore implements CalendarApplyStore {
  snapshot: ProtectedCalendarSnapshot;
  audits = new Map<string, CalendarApplyAudit>();
  backups = new Map<string, CalendarApplyBackup>();
  admin = true;
  failAt = 0;
  writes = 0;
  transactions = 0;
  reads = 0;
  constructor(s: ProtectedCalendarSnapshot) { this.snapshot = structuredClone(s); }
  async run<T>(callback: (tx: CalendarApplyTransaction) => Promise<T>): Promise<T> {
    this.transactions++;
    const snapshot = structuredClone(this.snapshot), audits = structuredClone(this.audits), backups = structuredClone(this.backups);
    const matches = new Map(snapshot.matches.map(r => [r.id, r.data]));
    let writes = 0;
    const read = () => { assert.equal(writes, 0, "all reads before writes"); this.reads++; };
    const write = () => { writes++; if (writes === this.failAt) throw new Error("simulated write failure"); };
    const result = await callback({
      isAdminActive: async () => { read(); return this.admin; },
      readAudit: async id => { read(); return audits.get(id) ?? null; },
      readSnapshot: async () => { read(); return snapshot; },
      createAudit: (id, audit) => { write(); assert.ok(!audits.has(id)); audits.set(id, structuredClone(audit)); },
      createBackup: (id, backup) => { write(); const key = `${id}/${backup.matchId}`; assert.ok(!backups.has(key)); backups.set(key, structuredClone(backup)); },
      moveMatch: (id, week) => { write(); const m = matches.get(id); assert.ok(m); matches.set(id, { ...m, calendarMatchweek: week }); },
      removeMatch: id => { write(); assert.ok(matches.delete(id)); },
      createMatch: (id, data) => { write(); assert.ok(!matches.has(id)); matches.set(id, structuredClone(data)); },
    });
    this.snapshot = { ...snapshot, matches: [...matches].map(([id, data]) => ({ id, data })) };
    this.audits = audits; this.backups = backups; this.writes += writes;
    return result;
  }
}
const apply = (store: FakeStore, c: CalendarApplyCommand) => applyCalendarReorganization(store, uid, c);
const gateEnv = { NODE_ENV: "development", LUDI_CALENDAR_REORGANIZATION_EMULATOR_WRITE: "1", FIREBASE_ADMIN_PROJECT_ID: "demo-calendar", GCLOUD_PROJECT: "demo-calendar", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-calendar", NEXT_PUBLIC_USE_FIREBASE_EMULATORS: "true", FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099" };

describe("C3C.3 write set and atomic save", () => {
  it("moves only the organizational field and backs up the whole original data", async () => {
    const s = base(), c = command(s), store = new FakeStore(s);
    const r = await apply(store, c); assert.equal(r.status, "applied"); assert.equal(r.replayed, false);
    assert.deepEqual(r.movedMatchIds, ["ab", "cd"]); assert.equal(r.backups, 2);
    assert.deepEqual(store.snapshot.matches.find(m => m.id === "ab")?.data, { ...s.matches[0].data, calendarMatchweek: 3 });
    assert.deepEqual(store.backups.get(`${r.auditId}/ab`)?.before, s.matches[0].data);
    assert.deepEqual(store.snapshot.matches.find(m => m.id === "ac"), s.matches[2]);
    assert.equal(store.audits.get(r.auditId)?.adminUid, uid); assert.equal(store.writes, 7);
  });
  it("creates two future sporting fixtures without inventing time, score or publication", async () => {
    const s = base(), store = new FakeStore(s), r = await apply(store, command(s));
    for (const id of r.createdMatchIds) {
      const m = store.snapshot.matches.find(row => row.id === id)?.data; assert.ok(m);
      assert.equal(m.matchweek, 3); assert.equal(m.matchweekId, "mw3"); assert.equal(m.calendarMatchweek, 1);
      assert.equal(m.status, "postponed"); assert.equal(m.published, false); assert.equal(m.date, ""); assert.equal(m.time, "");
      assert.ok(!("homeScore" in m)); assert.ok(!("awayScore" in m));
    }
    const postInput = buildAuthoritativeCalendarInput(store.snapshot, { ...command(s).validation, targetMatchweek: 3 });
    assert.deepEqual(prepareReorganization(postInput).errors, []);
  });
  it("preserves every existing sporting and disciplinary document on a pure swap", async () => {
    const s = base(); s.sporting = { ...s.sporting!, rows: { ...s.sporting!.rows,
      disciplinaryRecords: [{ id: "record", data: { lastProcessedMatchweek: 2, processedSourceMatchIds: ["ab"] } }],
      disciplinarySuspensions: [{ id: "red", data: { sourceMatchId: "ab", sourceMatchweek: 1, servedMatchIds: ["ac"], servedMatchweeks: [2] } }],
      matchReports: [{ id: "ab", data: { matchId: "ab", data: { matchweek: 1, homeScore: 3, awayScore: 2 } } }],
      officialCommunications: [{ id: "mw2", data: { matchweek: 2, status: "published" } }],
      matchweekAwards: [{ id: "awards", data: { matchweek: 1, confirmed: true } }],
    } };
    const store = new FakeStore(s), r = await apply(store, command(s, swap(), 2));
    assert.equal(r.movedMatchIds.length, 4); assert.equal(r.createdMatchIds.length, 0);
    assert.deepEqual(store.snapshot.sporting, s.sporting); assert.equal(store.snapshot.matches.find(m => m.id === "ab")?.data.matchweekId, "mw1");
  });
  it("safely replaces only unplayed verified fixtures and backs up their originals", async () => {
    const { s, c } = replacementCase(), store = new FakeStore(s), r = await apply(store, c);
    assert.deepEqual(r.removedMatchIds, ["ae", "bf"]); assert.equal(r.createdMatchIds.length, 5);
    assert.equal(store.snapshot.matches.some(m => m.id === "ae" || m.id === "bf"), false);
    assert.deepEqual(store.backups.get(`${r.auditId}/ae`)?.before, s.matches.find(m => m.id === "ae")?.data);
    assert.deepEqual(store.snapshot.matches.find(m => m.id === "ad"), s.matches[0]);
    assert.equal(store.writes, 10);
  });
  it("idempotently replays after the original baseline has changed", async () => {
    const s = base(), c = command(s), store = new FakeStore(s), r = await apply(store, c), count = store.writes;
    const replay = await apply(store, c); assert.deepEqual(replay, { ...r, replayed: true });
    assert.equal(store.writes, count); assert.equal(store.audits.size, 1); assert.equal(store.backups.size, 2);
  });
  it("does not return a previous success to a revoked administrator", async () => {
    const s = base(), c = command(s), store = new FakeStore(s); await apply(store, c); store.admin = false;
    await assert.rejects(() => apply(store, c), /non più autorizzato/);
  });
  it("aborts atomically if any individual write fails, including backups and audit", async () => {
    const s = base(), c = command(s);
    for (let failAt = 1; failAt <= 7; failAt++) {
      const store = new FakeStore(s); store.failAt = failAt;
      await assert.rejects(() => apply(store, c), /simulated write failure/);
      assert.deepEqual(store.snapshot, s); assert.equal(store.audits.size, 0); assert.equal(store.backups.size, 0); assert.equal(store.writes, 0);
    }
  });
  it("aborts atomically if replacement or new fixture creation fails", async () => {
    const { s, c } = replacementCase(); for (let failAt = 1; failAt <= 10; failAt++) {
      const store = new FakeStore(s); store.failAt = failAt;
      await assert.rejects(() => apply(store, c)); assert.deepEqual(store.snapshot, s); assert.equal(store.audits.size, 0); assert.equal(store.backups.size, 0);
    }
  });
  it("blocks a stale preview after a score changes", async () => {
    const s = base(), c = command(s), store = new FakeStore(s);
    store.snapshot.matches[0].data.homeScore = 4;
    await assert.rejects(() => apply(store, c), e => e instanceof CalendarApplyRejected && e.status === "stale"); assert.equal(store.writes, 0);
  });
  it("blocks a stale preview after sporting guards change even if schedule did not", async () => {
    const s = base(), c = command(s, swap(), 2), store = new FakeStore(s);
    store.snapshot.sporting = { ...s.sporting!, rows: { ...s.sporting!.rows, disciplinaryRecords: [{ id: "new", data: { lastProcessedMatchweek: 3 } }] } };
    await assert.rejects(() => apply(store, c), /proiezione sportiva è cambiata/); assert.equal(store.writes, 0);
  });
  it("blocks newly introduced active operations", async () => {
    const s = base(), c = command(s), store = new FakeStore(s); store.snapshot.sporting = { ...s.sporting!, activeOperations: ["LIVE"] };
    await assert.rejects(() => apply(store, c), /Operazioni in corso/); assert.equal(store.writes, 0);
  });
  it("blocks references added to a proposed replacement after preview", async () => {
    const { s, c } = replacementCase(), store = new FakeStore(s); store.snapshot.sporting = { ...s.sporting!, replacementReferences: { ae: ["galleryAlbums"], bf: [] } };
    await assert.rejects(() => apply(store, c), /riferimenti collegati/); assert.equal(store.writes, 0);
  });
  it("rejects a fabricated reviewed sporting projection", async () => {
    const s = base(), c = command(s), store = new FakeStore(s); const fake = JSON.parse(c.reviewedSporting); fake.fixtures[0].sportingMatchweek = 1;
    await assert.rejects(() => apply(store, { ...c, reviewedSporting: JSON.stringify(fake) }), /proiezione sportiva è cambiata/); assert.equal(store.writes, 0);
  });
  it("rejects an invalid or unknown field before reading Firestore", async () => {
    const s = base(), c = command(s), store = new FakeStore(s);
    await assert.rejects(() => applyCalendarReorganization(store, uid, { ...c, admin: true }));
    await assert.rejects(() => applyCalendarReorganization(store, uid, { ...c, validation: { ...c.validation, plan: { ...c.validation.plan, moves: [{ matchId: "ab", toMatchweek: 3, homeScore: 100 }] } } }));
    assert.equal(store.transactions, 0);
  });
  it("does not overwrite a corrupt audit document", async () => {
    const s = base(), c = command(s), store = new FakeStore(s), r = await apply(store, c);
    store.audits.get(r.auditId)!.createdMatchIds = ["bad", "other"];
    await assert.rejects(() => apply(store, c), /Registro di riorganizzazione non verificabile/);
  });
  it("limits one transaction without splitting writes", () => {
    const s = base(), c = command(s);
    c.validation.plan.moves = Array.from({ length: MAX_APPLY_CHANGES + 1 }, (_, i) => ({ matchId: `id${i}`, toMatchweek: 3 }));
    assert.throws(() => buildCalendarApplyWriteSet(s, c, calendarApplyDigest(uid, c)), /Massimo 100/);
  });
  it("canonicalizes the command and deterministically generates fixture ids", () => {
    const s = base(), c = command(s), parsed = parseCalendarApplyCommand(c), d = calendarApplyDigest(uid, parsed);
    assert.equal(d, calendarApplyDigest(uid, parseCalendarApplyCommand(JSON.parse(JSON.stringify(c)))));
    assert.notEqual(d, calendarApplyDigest("other-admin", parsed));
    assert.deepEqual(buildCalendarApplyWriteSet(s, parsed, d).fixtures.map(f => f.id), [`reorg-${d}-1`, `reorg-${d}-2`]);
  });
  it("blocks a second admin applying the same obsolete plan after a successful save", async () => {
    const s = base(), c = command(s), store = new FakeStore(s); await apply(store, c);
    const writes = store.writes; await assert.rejects(() => applyCalendarReorganization(store, "admin-2", c), e => e instanceof CalendarApplyRejected && e.status === "stale");
    assert.equal(store.writes, writes); assert.equal(store.audits.size, 1);
  });
});

describe("C3C.3 fail-closed emulator gate and HTTP boundary", () => {
  it("requires explicit local demo opt-in", () => {
    assert.equal(calendarApplyEmulatorEnabled(gateEnv), true);
    for (const key of Object.keys(gateEnv)) assert.equal(calendarApplyEmulatorEnabled({ ...gateEnv, [key]: undefined }), false, key);
  });
  it("blocks all production and Vercel deployments even with opt-in", () => {
    for (const extra of [{ NODE_ENV: "production" }, { VERCEL: "1" }, { VERCEL_ENV: "preview" }, { FIREBASE_ADMIN_PROJECT_ID: "ludi-os" }, { GOOGLE_CLOUD_PROJECT: "ludi-os" }, { NEXT_PUBLIC_FIREBASE_PROJECT_ID: "ludi-os" }, { FIRESTORE_EMULATOR_HOST: "remote:8080" }, { FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:0" }, { FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:65536" }]) assert.equal(calendarApplyEmulatorEnabled({ ...gateEnv, ...extra }), false);
  });
  const request = (c: unknown) => new Request("http://localhost/api/admin/calendar-reorganization/apply", { method: "POST", body: JSON.stringify(c) });
  it("does not authorize or read Firestore when the write gate is disabled", async () => {
    const response = await handleCalendarApply(request({}), { enabled: () => false, authorize: async () => { throw new Error("must not run"); }, apply: async () => { throw new Error("must not run"); } });
    assert.equal(response.status, 403);
  });
  it("rejects unauthorized and forbidden calls before apply", async () => {
    for (const err of ["UNAUTHORIZED", "FORBIDDEN"]) {
      const response = await handleCalendarApply(request({}), { enabled: () => true, authorize: async () => { throw new Error(err); }, apply: async () => { throw new Error("must not run"); } });
      assert.equal(response.status, err === "UNAUTHORIZED" ? 401 : 403);
    }
  });
  it("rejects malformed or oversized bodies without apply", async () => {
    const deps = { enabled: () => true, authorize: async () => ({ uid }), apply: async () => { throw new Error("must not run"); } };
    assert.equal((await handleCalendarApply(request({}), deps)).status, 400);
    assert.equal((await handleCalendarApply(new Request("http://localhost", { method: "POST", body: "x".repeat(1024 * 1024 + 1) }), deps)).status, 413);
    assert.equal((await handleCalendarApply(new Request("http://localhost"), deps)).status, 405);
  });
  it("returns a successful receipt only after the transactional store completes", async () => {
    const s = base(), c = command(s), store = new FakeStore(s);
    const response = await handleCalendarApply(request(c), { enabled: () => true, authorize: async () => ({ uid }), apply: (user, payload) => applyCalendarReorganization(store, user, payload) });
    assert.equal(response.status, 200); assert.equal(response.headers.get("cache-control"), "no-store");
    const result = await response.json(); assert.equal(result.status, "applied"); assert.ok(store.audits.has(result.auditId));
  });
  it("reports stale validation as a 409 and uncertain commit outcome as a 503", async () => {
    const s = base(), c = command(s);
    const deps = { enabled: () => true, authorize: async () => ({ uid }) };
    const stale = await handleCalendarApply(request(c), { ...deps, apply: async () => { throw new CalendarApplyRejected("stale", ["obsoleta"]); } });
    assert.equal(stale.status, 409); assert.equal((await stale.json()).status, "stale");
    const uncertain = await handleCalendarApply(request(c), { ...deps, apply: async () => { throw new Error("network-secret"); } });
    assert.equal(uncertain.status, 503); assert.ok(!(await uncertain.text()).includes("network-secret"));
  });
});
