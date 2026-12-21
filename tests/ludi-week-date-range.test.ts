import { test } from "vitest";
import assert from "node:assert/strict";
import {
  isLudiWeekDate, parseLudiWeekDateRange, readLudiWeekDateScope,
  selectLudiWeekDateMatches, resolveLudiWeekDateMatches, validateLudiWeekDateScopeRequest,
} from "../src/services/calendar/LudiWeekDateRange";

const range = { from: "2026-12-14", to: "2026-12-20" };
const fixture = (id: string, date = range.from, matchweek = 12) => ({
  id, date, matchweek, seasonId: "season-one", status: "played",
  published: true, homeTeamId: "home", awayTeamId: "away",
  matchType: "regularSeason", calendarMatchweek: 17,
});
const report = (matchId: string, status = "published", gameStatus = "played") => ({
  matchId, seasonId: "season-one", status, data: { matchId, status: gameStatus },
});
const select = (fixtures: ReturnType<typeof fixture>[], reports: unknown[]) =>
  selectLudiWeekDateMatches(fixtures, reports, "season-one", 18, range);

test("date civili valide, inclusi anni bisestili", () => {
  for (const date of ["2024-02-29", "2000-02-29", "2026-12-31"]) assert.equal(isLudiWeekDate(date), true);
  for (const date of ["2026-02-29", "1900-02-29", "2026-04-31", "2026-12-00", "0000-01-01", "2026-13-01", "2026-1-01", "2026-12-01T00:00:00Z", "2026-12-01\n"]) assert.equal(isLudiWeekDate(date), false);
});
test("intervallo inclusivo, anche di un giorno; input inverso o ambiguo rifiutato", () => {
  assert.deepEqual(parseLudiWeekDateRange({ from: range.from, to: range.from }), { from: range.from, to: range.from });
  for (const input of [null, {}, { from: range.to, to: range.from }, { ...range, extra: true }, { ...range, to: "2026-02-30" }])
    assert.throws(() => parseLudiWeekDateRange(input), /INVALID_LUDI_WEEK_DATE_RANGE/);
});
test("recuperi da giornate diverse e confini inclusi senza mutare l'input", () => {
  const fixtures = [fixture("z", range.to, 4), fixture("a", range.from, 13), fixture("out", "2026-12-21", 18), fixture("before", "2026-12-13", 18)];
  const before = JSON.stringify(fixtures);
  const result = select(fixtures, fixtures.map(f => report(f.id)));
  assert.deepEqual(result.matchIds, ["a", "z"]);
  assert.deepEqual(result.matches.map(f => [f.id, f.matchweek, f.calendarMatchweek]), [["a", 18, 17], ["z", 18, 17]]);
  assert.equal(result.ready, true);
  assert.equal(JSON.stringify(fixtures), before);
});
test("nessuna contaminazione di stagione, playoff, riposi o gare non disputate", () => {
  const fixtures = [
    fixture("real"), {...fixture("other"), seasonId: "season-two"},
    {...fixture("playoff"), matchType: "titlePlayoff"},
    {...fixture("bye"), awayTeamId: "__ludi_bye__"},
    ...["postponed", "walkover", "finished", "live", "scheduled", "cancelled"].map(status => ({ ...fixture(status), status })),
  ];
  assert.deepEqual(select(fixtures, fixtures.map(f => report(f.id))).matchIds, ["real"]);
});
test("tabellini non pubblicati, mancanti, incoerenti e tavolino bloccano la conferma", () => {
  const fixtures = [fixture("real"), fixture("missing"), fixture("draft"), fixture("wrong"), fixture("walkover-report"), {...fixture("unpublished"), published: false}];
  const result = select(fixtures, [report("real"), report("draft", "draft"), {...report("wrong"), data: { matchId: "elsewhere" }}, report("walkover-report", "published", "walkover"), report("unpublished")]);
  assert.deepEqual(result.matchIds, ["real"]);
  assert.deepEqual(result.pendingMatchIds, ["draft", "missing", "unpublished", "walkover-report", "wrong"]);
  assert.equal(result.ready, false);
});
test("riferimenti duplicati o date impossibili non autorizzano il piano", () => {
  const result = select([fixture("duplicate"), fixture("duplicate"), fixture("bad-date", "2026-02-30"), fixture("reports")], [report("duplicate"), report("reports"), report("reports")]);
  assert.deepEqual(result.invalidMatchIds, ["bad-date", "duplicate", "reports"]);
  assert.equal(result.ready, false);
});
test("nessuna partita idonea: niente piano", () => {
  assert.equal(select([fixture("old", "2026-12-01")], [report("old")]).ready, false);
});
test("due gare della stessa squadra restano due gare distinte", () => {
  const result = select([fixture("first"), fixture("second")], [report("first"), report("second")]);
  assert.equal(result.ready, true);
  assert.equal(result.matches.length, 2);
});
test("pubblicazioni ordinarie intatte e nuovo intervallo solo per premi non assegnati", () => {
  for (const state of [{status: "published"}, {topFiveConfirmed: true}, {playerOfTheWeekConfirmed: true}, {ludiWeekPublished: true}, {goalOfTheWeek: {matchId: "a"}}, {calendarAwardMatchIds: ["a"]}]) {
    assert.equal(validateLudiWeekDateScopeRequest(state, null), null);
    assert.throws(() => validateLudiWeekDateScopeRequest(state, range), /LUDI_WEEK_SCOPE_LOCKED/);
  }
  assert.deepEqual(validateLudiWeekDateScopeRequest(null, range), range);
});
test("intervallo e snapshot congelati, anche dopo revoca GOTW", () => {
  const frozen = {calendarAwardDateRange: range, calendarAwardMatchIds: ["z", "a"], goalOfTheWeek: null};
  assert.deepEqual(readLudiWeekDateScope(frozen), {range, matchIds: ["a", "z"]});
  assert.deepEqual(validateLudiWeekDateScopeRequest(frozen, range), range);
  assert.throws(() => validateLudiWeekDateScopeRequest(frozen, null), /LUDI_WEEK_SCOPE_LOCKED/);
  assert.throws(() => validateLudiWeekDateScopeRequest(frozen, {...range, to: "2026-12-22"}), /LUDI_WEEK_SCOPE_LOCKED/);
  for (const ids of [undefined, [], ["a", "a"], [4], [""]]) assert.throws(() => readLudiWeekDateScope({...frozen, calendarAwardMatchIds: ids}), /INVALID_LUDI_WEEK_DATE_SNAPSHOT/);
});

test("snapshot: non aggiunge nuove gare e mantiene l'ID anche dopo lo spostamento della data", () => {
  const fixtures = [fixture("frozen", "2026-12-22", 4), fixture("new")];
  const result = resolveLudiWeekDateMatches(fixtures, fixtures.map(f => report(f.id)), "season-one", 18, range, ["frozen"]);
  assert.equal(result.ready, true);
  assert.deepEqual(result.matchIds, ["frozen"]);
  assert.equal(result.matches[0].date, "2026-12-22");
  assert.deepEqual(resolveLudiWeekDateMatches(fixtures, fixtures.map(f => report(f.id)), "season-one", 18, range, ["missing"]).invalidMatchIds, ["missing"]);
});
