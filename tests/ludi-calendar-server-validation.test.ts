import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { mapMatch } from "../src/lib/firestore/mappers/MatchDocumentMapper";
import { prepareReorganization, searchReorganization, type ReorganizationPlan } from "../src/services/calendar/LudiCalendarReorganization";
import { buildLegacyByeOverlay } from "../src/services/calendar/LudiLegacyByes";
import {
  calendarValidationBaseline, parseCalendarValidationCommand, MAX_VALIDATION_BODY_BYTES,
  type CalendarValidationCommand,
} from "../src/services/calendar/CalendarReorganizationValidation";
import {
  buildAuthoritativeCalendarInput, validateAuthoritativeCalendar,
  type CalendarValidationSnapshot, type CalendarRow,
} from "../src/server/calendar/CalendarReorganizationValidator";
import { handleCalendarValidation } from "../src/server/calendar/CalendarReorganizationValidationHttp";
import { readCalendarValidationSnapshot } from "../src/server/calendar/CalendarReorganizationValidationLoader";

const seasonId = "championship_2026-27";
const teamIds = ["A", "B", "C", "D"];
const BYE = "__ludi_bye__";
const row = (id: string, matchweek: number, homeTeamId: string, awayTeamId: string, overrides: Record<string, unknown> = {}): CalendarRow => ({
  id, data: { seasonId, matchweek, matchweekId: `mw${matchweek}`, matchType: "regularSeason", homeTeamId, awayTeamId,
    date: "2026-10-12", time: "21:30", status: "played", published: true, homeScore: 3, awayScore: 2, ...overrides },
});
const entries = (ids: string[]) => ids.map(id => ({ id, data: { seasonId, teamId: id, status: "active" } }));
const teams = (ids: string[]) => ids.map(id => ({ id, data: { name: id } }));
const snapshot = (): CalendarValidationSnapshot => ({ seasonId,
  season: { competitionId: "championship", status: "active", startYear: 2026, endYear: 2027, isCurrent: true },
  competition: { id: "championship", data: { name: "Championship" } },
  teamEntries: entries(teamIds), teams: teams(teamIds), withdrawals: [],
  matches: [row("ab", 1, "A", "B"), row("cd", 1, "C", "D"), row("ac", 2, "A", "C"), row("bd", 2, "B", "D")],
});
const draft = (): ReorganizationPlan => ({ moves: [{ matchId: "ab", toMatchweek: 3 }, { matchId: "cd", toMatchweek: 3 }],
  fixtures: [{ matchweek: 1, homeTeamId: "A", awayTeamId: "D" }, { matchweek: 1, homeTeamId: "B", awayTeamId: "C" }], replacedMatchIds: [] });
const empty = (): ReorganizationPlan => ({ moves: [], fixtures: [], replacedMatchIds: [] });
const command = (s = snapshot(), plan = draft(), targetMatchweek = 3, includeIncompleteWeeks = false): CalendarValidationCommand => ({
  seasonId, targetMatchweek, includeIncompleteWeeks, plan,
  baseline: calendarValidationBaseline({ teamIds, withdrawnTeamIds: [], matches: s.matches.map(m => mapMatch(m.id, m.data)), targetMatchweek, includeIncompleteWeeks }),
});
function authoritativeCommand(s: CalendarValidationSnapshot, plan: ReorganizationPlan, targetMatchweek = 3, includeIncompleteWeeks = false) {
  const c = { ...command(s, plan, targetMatchweek, includeIncompleteWeeks), baseline: "" };
  return { ...c, baseline: calendarValidationBaseline(buildAuthoritativeCalendarInput(s, c)) };
}
function changeMatch(s: CalendarValidationSnapshot, matchId: string, patch: Record<string, unknown>): CalendarValidationSnapshot {
  return { ...s, matches: s.matches.map(m => m.id === matchId ? { ...m, data: { ...m.data, ...patch } } : m) };
}

// A valid response in this phase is structural only; it is never permission to write.
function assertReadOnly(value: { readOnly: boolean; writeEnabled: boolean }) {
  assert.equal(value.readOnly, true); assert.equal(value.writeEnabled, false);
}

describe("C3C.1 - Server validation of calendar proposals", () => {
  it("reconstructs from raw documents, verifies a proposal moving two played fixtures, and does not mutate inputs", () => {
    const s = snapshot(); const c = parseCalendarValidationCommand(command(s)); const before = JSON.stringify([s, c]);
    const result = validateAuthoritativeCalendar(s, c);
    assertReadOnly(result); assert.equal(result.status, "valid");
    assert.deepEqual(result.counts, { moves: 2, fixtures: 2, replacements: 0, playedMoves: 2 });
    assert.equal(JSON.stringify([s, c]), before);
    assert.equal(s.matches[0].data.matchweekId, "mw1");
  });
  it("uses canonical ordering and ignores title playoffs, matching the browser mapper", () => {
    const s = snapshot(); const c = command(s);
    const other = { ...s, matches: [...s.matches].reverse().concat(row("playoff", 1, "A", "D", { matchType: "titlePlayoff" })), teamEntries: [...s.teamEntries].reverse() };
    assert.equal(validateAuthoritativeCalendar(other, c).status, "valid");
  });
  it("rejects a stale browser after a result, status, date, placement or publication change", () => {
    const s = snapshot(); const c = command(s);
    for (const patch of [{ homeScore: 4 }, { status: "finished" }, { date: "2026-11-12" }, { calendarMatchweek: 2 }, { published: false }]) {
      assert.equal(validateAuthoritativeCalendar(changeMatch(s, "ab", patch), c).status, "stale");
    }
  });
  it("rejects added or missing matches in the authoritative season", () => {
    const s = snapshot(); const c = command(s);
    assert.equal(validateAuthoritativeCalendar({ ...s, matches: [...s.matches, row("future", 4, "A", "D")] }, c).status, "stale");
    assert.equal(validateAuthoritativeCalendar({ ...s, matches: s.matches.slice(1) }, c).status, "stale");
  });
  it("rejects a stale set of active teams or official withdrawals", () => {
    const s = snapshot(); const c = command(s);
    const retired = { ...s, withdrawals: [{ id: "D", data: { seasonId, teamId: "D", state: "active", effectsApplied: true } }] };
    assert.equal(validateAuthoritativeCalendar(retired, c).status, "stale");
    const removed = { ...s, teamEntries: s.teamEntries.map(e => e.id === "D" ? { ...e, data: { ...e.data, status: "withdrawn" } } : e) };
    assert.equal(validateAuthoritativeCalendar(removed, c).status, "stale");
  });
  it("does not trust a client baseline with fabricated statuses or placements", () => {
    const s = snapshot(); const fake = changeMatch(s, "ab", { status: "scheduled", published: false, homeScore: undefined, awayScore: undefined });
    assert.equal(validateAuthoritativeCalendar(s, command(fake)).status, "stale");
  });
  it("rejects an invalid plan even with an exact baseline", () => {
    const s = snapshot(); const c = command(s, { ...empty(), moves: [{ matchId: "ab", toMatchweek: 2 }] });
    const result = validateAuthoritativeCalendar(s, c);
    assert.equal(result.status, "invalid"); assert.ok(result.issues.some(e => e.includes("due volte")));
  });
  it("rejects a match from outside the season and duplicate IDs", () => {
    const s = snapshot(); const c = command(s, { ...empty(), moves: [{ matchId: "other-season-match", toMatchweek: 3 }] });
    assert.equal(validateAuthoritativeCalendar(s, c).status, "invalid");
    assert.equal(validateAuthoritativeCalendar({ ...s, matches: [...s.matches, s.matches[0]] }, c).status, "blocked");
    assert.equal(validateAuthoritativeCalendar(changeMatch(s, "ab", { seasonId: "other" }), c).status, "blocked");
  });
  it("blocks replacement of played, published or scored games", () => {
    const s = snapshot(); const p = { ...empty(), replacedMatchIds: ["ab"] };
    for (const variant of [s, changeMatch(s, "ab", { status: "scheduled" }), changeMatch(s, "ab", { status: "scheduled", published: false })]) {
      const r = validateAuthoritativeCalendar(variant, command(variant, p));
      assert.equal(r.status, "invalid"); assert.ok(r.issues.some(e => e.includes("Sostituzione")));
    }
  });
  it("requires an explicit false published flag, not the mapper's legacy default", () => {
    const s = changeMatch(snapshot(), "ab", { status: "scheduled", published: undefined, homeScore: undefined, awayScore: undefined });
    const r = validateAuthoritativeCalendar(s, command(s, { ...empty(), replacedMatchIds: ["ab"] }));
    assert.equal(r.status, "invalid"); assert.ok(r.issues.some(e => e.includes("esplicitamente")));
  });
  it("verifies a structurally valid replacement without granting sporting clearance", () => {
    const ids = ["A", "B", "C", "D", "E", "F"];
    const matches: CalendarRow[] = [];
    for (let week = 0; week < 3; week++) for (let i = 0; i < 3; i++) {
      matches.push(row(`${week + 1}-${i}`, week + 1, ids[i], ids[3 + (i + week) % 3], week === 2 ?
        { status: "scheduled", published: false, homeScore: undefined, awayScore: undefined } : {}));
    }
    const s = { ...snapshot(), teamEntries: entries(ids), teams: teams(ids), matches };
    const input = buildAuthoritativeCalendarInput(s, { ...command(), targetMatchweek: 4 });
    const result = searchReorganization(prepareReorganization(input), { maxMoves: 5, maxNodes: 1_000_000, maxMs: 10000 });
    assert.ok(result.plan && result.plan.replacedMatchIds.length);
    const c = authoritativeCommand(s, result.plan, 4);
    const checked = validateAuthoritativeCalendar(s, c); assert.equal(checked.status, "valid"); assertReadOnly(checked);
    const missing = changeMatch(s, result.plan.replacedMatchIds[0], { published: undefined });
    assert.equal(validateAuthoritativeCalendar(missing, c).status, "invalid");
  });
  it("blocks unknown status, corrupt placement, malformed score or missing date instead of guessing defaults", () => {
    const s = snapshot(); const c = command(s);
    for (const patch of [{ status: "unknown" }, { calendarMatchweek: "11" }, { homeScore: "4" }, { date: undefined }, { matchweek: 0 }, { matchType: "unknown" }]) {
      assert.equal(validateAuthoritativeCalendar(changeMatch(s, "ab", patch), c).status, "blocked");
    }
  });
  it("blocks closed seasons, incomplete withdrawal activation and invalid season formats", () => {
    const s = snapshot(); const c = command(s);
    for (const patch of [{ status: "completed" }, { regularSeasonClosed: true }, { format: "unknown" }, { format: "double_round_robin", firstReturnMatchweek: null }]) {
      assert.equal(validateAuthoritativeCalendar({ ...s, season: { ...s.season, ...patch } }, c).status, "blocked");
    }
    assert.equal(validateAuthoritativeCalendar({ ...s, withdrawals: [{ id: "D", data: { seasonId, teamId: "D", state: "active", effectsApplied: false } }] }, c).status, "blocked");
  });
  it("blocks missing team documents, duplicate registrations and unknown competitions", () => {
    const s = snapshot(); const c = command(s);
    for (const variant of [{ ...s, teams: s.teams.slice(1) }, { ...s, teamEntries: [...s.teamEntries, s.teamEntries[0]] }, { ...s, competition: undefined }]) {
      assert.equal(validateAuthoritativeCalendar(variant, c).status, "blocked");
    }
  });
  it("protects live fixtures and cross-leg moves even with a current baseline", () => {
    const s = changeMatch(snapshot(), "ab", { status: "live" });
    assert.equal(validateAuthoritativeCalendar(s, command(s)).status, "invalid");
    const twoLegs = { ...snapshot(), season: { ...snapshot().season, format: "double_round_robin", firstReturnMatchweek: 3 } };
    const c = authoritativeCommand(twoLegs, draft());
    assert.equal(validateAuthoritativeCalendar(twoLegs, c).status, "invalid");
  });
  it("uses existing organizational placement instead of the original sporting week", () => {
    let s = snapshot();
    for (const id of ["ab", "cd"]) s = changeMatch(s, id, { calendarMatchweek: 2 });
    for (const id of ["ac", "bd"]) s = changeMatch(s, id, { calendarMatchweek: 1 });
    const p = draft(); p.fixtures = p.fixtures.map(f => ({ ...f, matchweek: 2 }));
    const c = command(s, p);
    assert.equal(validateAuthoritativeCalendar(s, c).status, "valid");
    assert.equal(s.matches[0].data.matchweek, 1);
    assert.equal(s.matches[0].data.matchweekId, "mw1");
  });
  it("verifies reverse home/away fixtures for the return leg and rejects the wrong direction", () => {
    const s = { ...snapshot(), season: { ...snapshot().season, format: "double_round_robin", firstReturnMatchweek: 3 } };
    const p = { ...empty(), fixtures: [{ matchweek: 3, homeTeamId: "B", awayTeamId: "A" }, { matchweek: 3, homeTeamId: "D", awayTeamId: "C" }] };
    const c = authoritativeCommand(s, p);
    assert.equal(validateAuthoritativeCalendar(s, c).status, "valid");
    const wrong = { ...p, fixtures: [{ matchweek: 3, homeTeamId: "A", awayTeamId: "B" }, p.fixtures[1]] };
    assert.equal(validateAuthoritativeCalendar(s, { ...c, plan: wrong }).status, "invalid");
  });
  it("verifies exactly one eligible bye and rejects reusing an ineligible historical bye", () => {
    const ids = [...teamIds, "E"];
    const s = { ...snapshot(), teamEntries: entries(ids), teams: teams(ids), matches: [
      row("ab", 1, "A", "B"), row("cd", 1, "C", "D"),
      row("bye", 1, "E", BYE, { status: "cancelled", published: false, homeScore: undefined, awayScore: undefined }),
    ] };
    const input = buildAuthoritativeCalendarInput(s, { ...command(), targetMatchweek: 2 });
    const p = searchReorganization(prepareReorganization(input), { maxMs: 10000 }).plan;
    assert.ok(p);
    const bye = p.fixtures.filter(f => f.awayTeamId === BYE);
    assert.equal(bye.length, 1); assert.notEqual(bye[0].homeTeamId, "E");
    const c = authoritativeCommand(s, p, 2);
    assert.equal(validateAuthoritativeCalendar(s, c).status, "valid");
    const wrong = { ...p, fixtures: p.fixtures.map(f => f.awayTeamId === BYE ? { ...f, homeTeamId: "E" } : f) };
    assert.equal(validateAuthoritativeCalendar(s, { ...c, plan: wrong }).status, "invalid");
  });
  it("reconstructs the known Bristol legacy overlay from server teams and withdrawal registration", () => {
    const ids = ["A", "B", "C", "west-ham", "wolves", "bristol-city"];
    const s = { ...snapshot(), teamEntries: entries(ids), teams: teams(ids).map(t => ({ ...t, data: { name: ({ "west-ham": "West Ham", "wolves": "Wolves", "bristol-city": "Bristol City" } as Record<string, string>)[t.id] ?? t.id } })),
      withdrawals: [{ id: "bristol-city", data: { seasonId, teamId: "bristol-city", state: "active", effectsApplied: true } }],
      matches: [row("bristol-a", 1, "bristol-city", "A"), row("b-c", 7, "B", "C"), row("a-c", 8, "A", "C")] };
    const input = buildAuthoritativeCalendarInput(s, command(s, draft(), 9));
    const virtual = input.matches.filter(m => m.awayTeamId === BYE);
    assert.deepEqual(virtual.map(m => [m.matchweek, m.homeTeamId]), [[1, "A"], [7, "west-ham"], [8, "wolves"]]);
    assert.ok(!input.teamIds.includes("bristol-city"));
    const info = s.teams.map(t => ({ id: t.id, name: String(t.data.name) }));
    const mapped = s.matches.map(m => mapMatch(m.id, m.data));
    const frontend = buildLegacyByeOverlay({ seasonId, seasonStartYear: 2026, seasonEndYear: 2027, competitionName: "Championship",
      teams: info.filter(t => t.id !== "bristol-city"), allTeams: info, withdrawnTeamIds: ["bristol-city"], matches: mapped });
    assert.equal(calendarValidationBaseline(input), calendarValidationBaseline({ ...input, matches: [...mapped, ...frontend] }));
    assert.equal(s.matches.length, 3);
  });
});

describe("C3C.1 - Strict validation request boundary", () => {
  it("accepts only a well-formed read-only command and produces fresh plan arrays", () => {
    const c = command(); const parsed = parseCalendarValidationCommand(c);
    assert.deepEqual(parsed, c); assert.notEqual(parsed.plan, c.plan); assert.notEqual(parsed.plan.moves, c.plan.moves);
  });
  it("rejects arbitrary client authority, write commands and extra properties", () => {
    const c = command();
    for (const bad of [{ ...c, action: "apply" }, { ...c, actorUid: "admin" }, { ...c, matches: [] }, { ...c, seasonId: "../other" },
      { ...c, targetMatchweek: "3" }, { ...c, includeIncompleteWeeks: 1 }, { ...c, baseline: "forged" }, { ...c, plan: { ...c.plan, writes: [] } }]) {
      assert.throws(() => parseCalendarValidationCommand(bad));
    }
  });
  it("rejects malformed, empty, oversized and conflicting plans", () => {
    const c = command();
    for (const plan of [null, [], empty(), { ...empty(), moves: [null] }, { ...empty(), moves: [{ matchId: "ab", toMatchweek: 101 }] },
      { ...empty(), moves: [{ matchId: "ab", toMatchweek: 2, status: "played" }] }, { ...empty(), moves: [{ matchId: "ab", toMatchweek: 2 }, { matchId: "ab", toMatchweek: 3 }] },
      { ...empty(), moves: [{ matchId: "ab", toMatchweek: 3 }], replacedMatchIds: ["ab"] }, { ...empty(), fixtures: [{ matchweek: 1, homeTeamId: "A", awayTeamId: "" }] },
      { ...empty(), replacedMatchIds: Array.from({ length: 1501 }, (_, i) => `match-${i}`) }]) {
      assert.throws(() => parseCalendarValidationCommand({ ...c, plan }));
    }
  });
});

const request = (body: unknown) => new Request("http://localhost/api/admin/calendar-reorganization/validate", { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
function dependencies(s = snapshot()) {
  const calls = { auth: 0, read: 0, errors: 0 };
  return { calls, deps: {
    authorize: async () => { calls.auth++; return { uid: "admin" }; },
    readSnapshot: async (id: string) => { calls.read++; assert.equal(id, seasonId); return s; },
    reportUnexpected: () => { calls.errors++; },
  } };
}
describe("C3C.1 - Read-only HTTP boundary", () => {
  it("returns valid, read-only and no-store for an authorized valid request", async () => {
    const d = dependencies(); const response = await handleCalendarValidation(request(command()), d.deps);
    assert.equal(response.status, 200); assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.json(); assert.equal(body.status, "valid"); assertReadOnly(body); assert.deepEqual(d.calls, { auth: 1, read: 1, errors: 0 });
  });
  it("rejects absent or forbidden admins before any snapshot reads", async () => {
    for (const [message, status] of [["UNAUTHORIZED", 401], ["FORBIDDEN", 403]] as const) {
      const d = dependencies(); d.deps.authorize = async () => { throw new Error(message); };
      const response = await handleCalendarValidation(request(command()), d.deps);
      assert.equal(response.status, status); assert.equal(d.calls.read, 0); assertReadOnly(await response.json());
    }
  });
  it("rejects non-POST and malformed or write-shaped requests before reading the calendar", async () => {
    const d = dependencies();
    const responses = await Promise.all([
      handleCalendarValidation(new Request("http://localhost", { method: "GET" }), d.deps),
      handleCalendarValidation(new Request("http://localhost", { method: "POST", body: "{" }), d.deps),
      handleCalendarValidation(request({ ...command(), action: "apply" }), d.deps),
    ]);
    assert.deepEqual(responses.map(r => r.status), [405, 400, 400]); assert.equal(d.calls.read, 0);
  });
  it("limits streamed body bytes, including multibyte content", async () => {
    const d = dependencies(); const response = await handleCalendarValidation(request({ padding: "é".repeat(MAX_VALIDATION_BODY_BYTES / 2 + 1) }), d.deps);
    assert.equal(response.status, 413); assert.equal(d.calls.read, 0);
  });
  it("returns conflict for a stale snapshot and a structurally invalid plan", async () => {
    const changed = dependencies(changeMatch(snapshot(), "ab", { homeScore: 4 }));
    const stale = await handleCalendarValidation(request(command()), changed.deps);
    assert.equal(stale.status, 409); assert.equal((await stale.json()).status, "stale");
    const d = dependencies(); const invalid = await handleCalendarValidation(request(command(snapshot(), { ...empty(), moves: [{ matchId: "invented", toMatchweek: 3 }] })), d.deps);
    assert.equal(invalid.status, 409); assert.equal((await invalid.json()).status, "invalid");
  });
  it("fails closed and does not disclose internal database errors", async () => {
    const d = dependencies(); d.deps.readSnapshot = async () => { throw new Error("internal-secret-database-detail"); };
    const response = await handleCalendarValidation(request(command()), d.deps);
    assert.equal(response.status, 503); assert.equal(d.calls.errors, 1);
    const body = await response.json(); assertReadOnly(body); assert.ok(!JSON.stringify(body).includes("internal-secret"));
  });
});

// In-memory read adapter. Deliberately offers no create, set, update or delete API.
// This also verifies that the loader uses a read-only transaction and a complete season query.
function fakeDatabase(s: CalendarValidationSnapshot) {
  type Ref = { path: string; kind: "doc" | "query"; limitCount?: number; seasonFilter?: string;
    collection: (part: string) => Ref; doc: (part: string) => Ref;
    limit: (count: number) => Ref; where: (field: string, operator: string, value: string) => Ref; };
  const docs = new Map<string, Record<string, unknown>>();
  if (s.season) docs.set(`seasons/${s.seasonId}`, s.season);
  if (s.competition) docs.set(`competitions/${s.competition.id}`, s.competition.data);
  for (const t of s.teams) docs.set(`teams/${t.id}`, t.data);
  for (const e of s.teamEntries) docs.set(`seasons/${s.seasonId}/teamEntries/${e.id}`, e.data);
  for (const w of s.withdrawals) docs.set(`seasons/${s.seasonId}/withdrawalRegistrations/${w.id}`, w.data);
  for (const m of s.matches) docs.set(`matches/${m.id}`, m.data);
  docs.set("matches/unrelated-match", { ...row("unrelated-match", 1, "A", "B").data, seasonId: "other-season" });
  const trace: string[] = [];
  function ref(path: string, kind: Ref["kind"], limitCount?: number, seasonFilter?: string): Ref {
    return { path, kind, limitCount, seasonFilter,
      collection: part => ref(`${path}/${part}`, "query"), doc: part => ref(`${path}/${part}`, "doc"),
      limit: count => ref(path, kind, count, seasonFilter), where: (field, operator, value) => {
        assert.equal(path, "matches"); assert.equal(field, "seasonId"); assert.equal(operator, "=="); return ref(path, kind, limitCount, value);
      } };
  }
  function document(path: string) { const data = docs.get(path); return { id: path.split("/").at(-1)!, exists: data !== undefined, data: () => data }; }
  const tx = {
    get: async (r: Ref) => {
      trace.push(r.path);
      if (r.kind === "doc") return document(r.path);
      const result = [...docs.keys()].filter(p => p.startsWith(`${r.path}/`) && p.split("/").length === r.path.split("/").length + 1)
        .filter(p => r.seasonFilter === undefined || docs.get(p)?.seasonId === r.seasonFilter).slice(0, r.limitCount);
      return { size: result.length, docs: result.map(document) };
    },
    getAll: async (...refs: Ref[]) => { trace.push(...refs.map(r => r.path)); return refs.map(r => document(r.path)); },
  };
  const db = { collection: (path: string) => ref(path, "query"),
    runTransaction: async (work: (t: typeof tx) => unknown, options: { readOnly?: boolean }) => {
      assert.deepEqual(options, { readOnly: true }); trace.push("READ_ONLY_TRANSACTION"); return work(tx);
    } };
  return { db: db as unknown as Parameters<typeof readCalendarValidationSnapshot>[0], trace, docs };
}
describe("C3C.1 - Firestore snapshot adapter (in memory, no SDK writes)", () => {
  it("reads the authoritative season, full match query, entries, withdrawals, teams and competition in a read-only transaction", async () => {
    const s = snapshot(); const f = fakeDatabase(s); const before = JSON.stringify([...f.docs]);
    const read = await readCalendarValidationSnapshot(f.db, seasonId);
    assert.equal(read.matches.length, 4); assert.equal(read.teams.length, 4); assert.equal(read.competition?.id, "championship");
    assert.ok(f.trace.includes(`seasons/${seasonId}/teamEntries`)); assert.ok(f.trace.includes(`seasons/${seasonId}/withdrawalRegistrations`));
    assert.ok(f.trace.includes("matches")); assert.ok(f.trace.includes("READ_ONLY_TRANSACTION"));
    assert.equal(validateAuthoritativeCalendar(read, command(s)).status, "valid"); assert.equal(JSON.stringify([...f.docs]), before);
  });
  it("does not silently hide malformed season match documents missing ordered fields", async () => {
    const s = changeMatch(snapshot(), "ab", { date: undefined }); const f = fakeDatabase(s);
    const read = await readCalendarValidationSnapshot(f.db, seasonId);
    assert.equal(read.matches.length, 4); assert.equal(validateAuthoritativeCalendar(read, command()).status, "blocked");
  });
  it("rejects closed or missing seasons and missing competition records", async () => {
    for (const s of [{ ...snapshot(), season: undefined }, { ...snapshot(), season: { status: "completed" } }, { ...snapshot(), competition: undefined }]) {
      await assert.rejects(() => readCalendarValidationSnapshot(fakeDatabase(s).db, seasonId));
    }
  });
  it("rejects a calendar or membership collection exceeding the read bound instead of truncating it", async () => {
    const tooManyMatches = { ...snapshot(), matches: Array.from({ length: 1501 }, (_, i) => row(`m${i}`, 1, "A", "B")) };
    await assert.rejects(() => readCalendarValidationSnapshot(fakeDatabase(tooManyMatches).db, seasonId));
    const tooManyEntries = { ...snapshot(), teamEntries: entries(Array.from({ length: 101 }, (_, i) => `team${i}`)) };
    await assert.rejects(() => readCalendarValidationSnapshot(fakeDatabase(tooManyEntries).db, seasonId));
  });
});
