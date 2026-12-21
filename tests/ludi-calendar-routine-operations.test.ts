import assert from "node:assert/strict";
import { describe, it } from "vitest";
import type { Match } from "../src/types/Match";
import { isRoutinePending, requiresProtectedCalendar, routineBaseline, makeRoutineScheduleCommand, makeRoutinePublicationCommand,
  parseCalendarRoutineCommand, planRoutineChanges, formatCalendarRoutineError } from "../src/services/calendar/CalendarRoutineOperations";
import { handleCalendarRoutine } from "../src/server/calendar/CalendarRoutineOperationsHttp";
const seasonId = "season";
const m = (id: string, matchweek: number, extra: Partial<Match> = {}): Match => ({ id, seasonId, matchweek, matchweekId: `mw${matchweek}`,
  matchType: "regularSeason", homeTeamId: "A", awayTeamId: "B", date: "2026-12-14", time: "21:30", venue: "Centro Sportivo Ludi",
  status: "scheduled", published: false, ...extra });
const played = () => m("old", 2, { calendarMatchweek: 11, status: "played", published: true, homeScore: 3, awayScore: 8 });
const pending = () => m("pending", 12, { calendarMatchweek: 2, status: "postponed", date: "", time: "", homeTeamId: "C", awayTeamId: "D" });
const other = () => m("other", 2, { calendarMatchweek: 12 });
const rows = () => [played(), pending(), other()];
const schedule = { status: "scheduled" as const, date: "2026-12-21", time: "20:30", venue: "Centro Sportivo Ludi" };
const scheduled = (match = pending()) => makeRoutineScheduleCommand(match, schedule);
const publish = (matches = rows(), week = 2) => makeRoutinePublicationCommand(seasonId, week, matches);
const run = (matches = rows()) => planRoutineChanges(matches, scheduled());

describe("C4.2A: protected routine calendar planner", () => {
  it("identifies moved and newly generated fixtures without treating an unchanged override as a move", () => {
    assert.equal(requiresProtectedCalendar(played()), true);
    assert.equal(requiresProtectedCalendar(m(`reorg-${"a".repeat(64)}-1`, 1)), true);
    assert.equal(requiresProtectedCalendar(m("x", 1, { calendarMatchweek: 1 })), false);
    assert.equal(requiresProtectedCalendar(m("x", 1, { matchType: "titlePlayoff", calendarMatchweek: 3 })), false);
  });
  it("programs a new pending fixture by changing only date, time, venue and status", () => {
    const matches = rows(); const before = JSON.stringify(matches);
    assert.deepEqual(run(matches), [{ matchId: "pending", patch: schedule }]);
    assert.equal(JSON.stringify(matches), before);
  });
  it("postpones a scheduled match without changing stored date or time", () => {
    const match = other(); const c = makeRoutineScheduleCommand(match, { ...schedule, status: "postponed" });
    assert.deepEqual(planRoutineChanges(rows(), c), [{ matchId: "other", patch: { ...schedule, status: "postponed", date: match.date, time: match.time } }]);
  });
  it("does not rewrite an unchanged schedule", () => {
    const match = other();
    assert.deepEqual(planRoutineChanges(rows(), makeRoutineScheduleCommand(match, { status: "scheduled", date: match.date, time: match.time, venue: match.venue })), []);
  });
  it("publishes organizational week, not the sporting week", () => {
    assert.deepEqual(planRoutineChanges(rows(), publish()), [{ matchId: "pending", patch: { published: true } }]);
    assert.deepEqual(planRoutineChanges(rows(), publish(rows(), 12)), [{ matchId: "other", patch: { published: true } }]);
  });
  it("publishes an unscheduled new recovery and schedules it later without changing publication or sporting identity", () => {
    const recovery = m(`reorg-${"a".repeat(64)}-1`, 13, { calendarMatchweek: 11, calendarRecovery: true, status: "postponed", date: "", time: "" });
    const matches = [played(), recovery];
    assert.deepEqual(planRoutineChanges(matches, publish(matches, 11)), [{ matchId: recovery.id, patch: { published: true } }]);
    const visible = { ...recovery, published: true };
    assert.deepEqual(planRoutineChanges([played(), visible], scheduled(visible)), [{ matchId: recovery.id, patch: schedule }]);
    const invalid = { ...recovery, status: "scheduled" as const };
    assert.throws(() => planRoutineChanges([played(), invalid], publish([played(), invalid], 11)), /data e orario/);
  });
  it("renders recovery IDs as the displayed team pair and hides unknown generated IDs", () => {
    const id = `reorg-${"b".repeat(64)}-2`;
    const recovery = m(id, 13, { displayInverted: true });
    const name = (id: string) => ({ A: "Oxford", B: "Wigan" } as Record<string, string>)[id];
    assert.equal(formatCalendarRoutineError(`Partita ${id} non pubblicabile.`, [recovery], name), "Partita Wigan – Oxford non pubblicabile.");
    assert.equal(formatCalendarRoutineError(`Partita ${id} non pubblicabile.`, [], name), "Partita recupero non identificato non pubblicabile.");
    assert.equal(formatCalendarRoutineError("Calendario cambiato.", [], name), "Calendario cambiato.");
  });
  it("does not rewrite historical published rows", () => {
    const matches = rows(); assert.deepEqual(planRoutineChanges(matches, publish(matches, 11)), []);
    const mixed = [...matches, m("future", 13, { calendarMatchweek: 11 })];
    assert.deepEqual(planRoutineChanges(mixed, publish(mixed, 11)), [{ matchId: "future", patch: { published: true } }]);
  });
  it("excludes byes from publication and prevents scheduling them", () => {
    const bye = m("bye", 2, { awayTeamId: "__ludi_bye__", status: "cancelled" }); const matches = [...rows(), bye];
    assert.deepEqual(planRoutineChanges(matches, publish(matches)), [{ matchId: "pending", patch: { published: true } }]);
    assert.throws(() => planRoutineChanges(matches, scheduled(bye)), /protetta/);
  });
  it("rejects stale date, status, sporting week, placement and team changes", () => {
    for (const extra of [{ date: "2026-12-15" }, { status: "scheduled" as const }, { matchweek: 13 }, { calendarMatchweek: 1 }, { homeTeamId: "E" }])
      assert.throws(() => run([played(), { ...pending(), ...extra }, other()]), /cambiato/);
  });
  it("rejects a publication when a match has entered or left the selected organizational group", () => {
    assert.throws(() => planRoutineChanges([...rows(), m("new", 13, { calendarMatchweek: 2 })], publish()), /cambiato/);
    assert.throws(() => planRoutineChanges([played(), { ...pending(), calendarMatchweek: 5 }, other()], publish()), /cambiato/);
  });
  it("baseline does not depend on snapshot order", () => {
    assert.equal(routineBaseline(rows()), routineBaseline(rows().reverse()));
  });
  it("rejects live, played, finished, walkover, cancelled or scored matches and playoffs", () => {
    for (const extra of [{ status: "live" as const }, { status: "played" as const }, { status: "finished" as const }, { status: "walkover" as const },
      { status: "cancelled" as const }, { homeScore: 0 }, { awayScore: 0 }, { matchType: "titlePlayoff" as const }]) {
      const p = { ...pending(), ...extra }; const matches = [played(), p, other()];
      assert.equal(isRoutinePending(p), false);
      assert.throws(() => planRoutineChanges(matches, scheduled(p)), /protetta/);
      assert.throws(() => planRoutineChanges(matches, publish(matches, p.matchType === "titlePlayoff" ? p.matchweek : 2)), /protetta/);
    }
  });
  it("rejects invalid dates, times, cancellation and injected membership fields", () => {
    const c = scheduled();
    for (const extra of [{ date: "2026-02-30" }, { time: "21:15" }, { status: "cancelled" }, { matchweek: 5 }, { homeTeamId: "Z" }, { published: true }])
      assert.throws(() => parseCalendarRoutineCommand({ ...c, ...extra }));
    assert.throws(() => parseCalendarRoutineCommand({ ...publish(), published: false }));
  });
  it("requires date and time for scheduled publication, allows explicit postponement", () => {
    const p = { ...pending(), status: "scheduled" as const }; const matches = [played(), p, other()];
    assert.throws(() => planRoutineChanges(matches, publish(matches)), /data e orario/);
    assert.deepEqual(planRoutineChanges(rows(), publish()), [{ matchId: "pending", patch: { published: true } }]);
  });
  it("rejects wrong season, duplicate IDs and a calendar without reorganization", () => {
    assert.throws(() => run([played(), { ...pending(), seasonId: "other" }]), /non verificabile/);
    assert.throws(() => run([played(), pending(), pending()]), /non verificabile/);
    const ordinary = m("ordinary", 1);
    assert.throws(() => planRoutineChanges([ordinary], scheduled(ordinary)), /non riorganizzato/);
  });
  it("rejects more than the maximum number of writes", () => {
    const many = [played(), ...Array.from({ length: 101 }, (_, i) => m(`x${i}`, 12, { calendarMatchweek: 2 }))];
    assert.throws(() => planRoutineChanges(many, publish(many)), /Troppe/);
  });
});

describe("C4.2A: HTTP boundary", () => {
  const request = (body: unknown, method = "POST") => new Request("http://localhost/routine", { method, ...(method === "POST" ? { body: JSON.stringify(body) } : {}) });
  const deps = { enabled: () => true, authorize: async () => ({ uid: "admin" }), run: async (_uid: string, _command: unknown) => ({ status: "saved" as const, changedMatchIds: ["pending"] }) };
  it("blocks outside emulator before authorization or mutation", async () => {
    const r = await handleCalendarRoutine(request(scheduled()), { ...deps, enabled: () => false, authorize: async () => assert.fail("auth called") });
    assert.equal(r.status, 403);
  });
  it("requires an administrator before dispatch", async () => {
    for (const error of ["UNAUTHORIZED", "FORBIDDEN"]) {
      const r = await handleCalendarRoutine(request(scheduled()), { ...deps, authorize: async () => { throw new Error(error); }, run: async () => assert.fail("write called") });
      assert.equal(r.status, error === "UNAUTHORIZED" ? 401 : 403);
    }
  });
  it("rejects injected data before dispatch and GET", async () => {
    assert.equal((await handleCalendarRoutine(request({ ...scheduled(), matchweek: 1 }), { ...deps, run: async () => assert.fail("write called") })).status, 400);
    assert.equal((await handleCalendarRoutine(request(null, "GET"), deps)).status, 405);
  });
  it("dispatches an exact command and returns verified receipt", async () => {
    const c = scheduled(); const r = await handleCalendarRoutine(request(c), { ...deps, run: async (uid, received) => {
      assert.equal(uid, "admin"); assert.deepEqual(received, c); return { status: "saved", changedMatchIds: ["pending"] };
    } });
    assert.equal(r.status, 200); assert.deepEqual(await r.json(), { status: "saved", changedMatchIds: ["pending"] });
  });
});

import { assertPredictionCutoffUnchanged, assertSurvivorRoundsPreserved } from "../src/server/calendar/CalendarRoutineGameProtection";
const gameRow = (id: string, matchweek: number, time: string, published = true, extra: Record<string, unknown> = {}) => ({
  id, data: { seasonId, matchweek, matchType: "regularSeason", homeTeamId: "A", awayTeamId: "B", status: "scheduled", published,
    date: "2026-12-21", time, ...extra },
});
describe("C4.2A: Games deadline and membership protection", () => {
  it("keeps cross-competition Prediction deadline unchanged when a later fixture is rescheduled", () => {
    const source = [gameRow("foreign", 8, "20:30", true, { seasonId: "other" }), gameRow("local", 3, "21:30")];
    assert.doesNotThrow(() => assertPredictionCutoffUnchanged("cross", ["foreign", "local"], source, [{ matchId: "local", patch: { time: "22:30" } }]));
  });
  it("blocks Prediction deadline changes and unverified tickets", () => {
    const source = [gameRow("foreign", 8, "21:00", true, { seasonId: "other" }), gameRow("local", 3, "21:30")];
    assert.throws(() => assertPredictionCutoffUnchanged("cross", ["foreign", "local"], source, [{ matchId: "local", patch: { time: "20:30" } }]), /scadenza Prediction/);
    assert.throws(() => assertPredictionCutoffUnchanged("cross", ["missing", "local"], source, []), /mancanti/);
  });
  it("allows complete new Survivor sporting rounds to be published regardless of organizational number", () => {
    const source = [gameRow("a", 3, "20:30", false, { calendarMatchweek: 1 }), gameRow("b", 3, "21:30", false, { calendarMatchweek: 1 })];
    assert.doesNotThrow(() => assertSurvivorRoundsPreserved(source, source.map(row => ({ matchId: row.id, patch: { published: true } }))));
  });
  it("blocks incomplete new Survivor rounds and additions to an already visible round", () => {
    const source = [gameRow("a", 3, "20:30", false, { calendarMatchweek: 1 }), gameRow("b", 3, "21:30", false, { calendarMatchweek: 2 })];
    assert.throws(() => assertSurvivorRoundsPreserved(source, [{ matchId: "a", patch: { published: true } }]), /incompleto/);
    assert.throws(() => assertSurvivorRoundsPreserved([gameRow("a", 3, "20:30"), source[1]], [{ matchId: "b", patch: { published: true } }]), /già visibile/);
  });
  it("blocks a blank kickoff from starting a Survivor round immediately", () => {
    assert.throws(() => assertSurvivorRoundsPreserved([gameRow("a", 3, "", false, { date: "", status: "postponed" })], [{ matchId: "a", patch: { published: true } }]), /Data\/orario/);
  });
  it("preserves Survivor cutoff for published sporting rounds", () => {
    const source = [gameRow("a", 3, "21:00", true, { calendarMatchweek: 1 }), gameRow("b", 3, "21:30", true, { calendarMatchweek: 2 })];
    assert.doesNotThrow(() => assertSurvivorRoundsPreserved(source, [{ matchId: "b", patch: { time: "22:00" } }]));
    assert.throws(() => assertSurvivorRoundsPreserved(source, [{ matchId: "b", patch: { time: "20:30" } }]), /scadenza Survivor/);
  });
});
