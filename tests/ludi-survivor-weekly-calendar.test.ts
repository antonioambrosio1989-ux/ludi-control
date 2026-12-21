import { test } from "vitest";
import assert from "node:assert/strict";
import { initialCalendarState, updateCalendarState, weeklyRound, type SourceMatch, type SurvivorCalendarState } from "../src/services/games/survivor/SurvivorCalendarRounds";
import { survivorWeekWindow, survivorWeekLabel } from "../src/services/games/survivor/SurvivorWeek";
import { weeklyGameWindow } from "../src/services/games/WeeklyGameSession";

const match = (id: string, date: string, matchweek: number, patch: Record<string, unknown> = {}): SourceMatch =>
  ({ id, date, time: "20:30", matchweek, homeTeamId: id+"-h", awayTeamId: id+"-a", published: true, status: "scheduled", ...patch });
const monday = "2026-12-21";
const fixtures = [
  match("monday", monday, 13), match("tuesday", "2026-12-22", 11), match("saturday", "2026-12-26", 8),
  match("sunday", "2026-12-27", 2), match("next", "2026-12-28", 13),
  match("unknown", "", 13, {status:"postponed",time:""}),
  match("postponed", "2026-12-23", 13, {status:"postponed"}),
  match("unpublished", "2026-12-23", 13, {published:false}),
  match("cancelled", "2026-12-23", 13, {status:"cancelled"}),
  match("bye", "2026-12-23", 13, {awayTeamId:"__ludi_bye__"}),
  match("badtime", "2026-12-23", 13, {time:""}), match("previous","2026-12-20",14),
];
const empty = (matches: SourceMatch[], now = monday+" 10:00") => initialCalendarState({seasonId:"s", now, matches, entries:[], legacyStart:1, legacyCurrent:1});
const update = (state: SurvivorCalendarState, matches: SourceMatch[], now = monday+" 10:00") =>
  updateCalendarState({state, now, matches, reports:new Map(), entries:[], legacyStart:1, legacyCurrent:1});

test("Survivor uses actual dates from Monday through Sunday irrespective of sporting round", () => {
  const r = weeklyRound(fixtures,monday)!;
  assert.equal(r.number,20261221);
  assert.equal(r.closesAt,"2026-12-21 20:30");
  assert.deepEqual(r.matches.map(m=>m.id),["monday","tuesday","saturday","sunday"]);
});
test("no published eligible fixtures means no weekly turn", () => {
  const unavailable = fixtures.filter(m=>["unknown","postponed","unpublished","cancelled","bye","badtime"].includes(m.id));
  assert.equal(weeklyRound(unavailable,monday),null);
  assert.equal(update(empty(unavailable),unavailable).rounds.length,0);
});
test("Prediction retains its existing window and Survivor displays the actual full week", () => {
  assert.equal(weeklyGameWindow(monday)?.endExclusive,"2026-12-26");
  assert.equal(survivorWeekWindow("2026-12-27")?.endExclusive,"2026-12-28");
  assert.equal(survivorWeekLabel(20261221),"21/12/2026 – 27/12/2026");
  assert.equal(survivorWeekLabel(20261221,"2026-12-26"),"21/12/2026 – 25/12/2026");
  assert.equal(survivorWeekLabel(13),"Matchweek 13");
});
test("empty legacy edition starts this civil week without inventing legacy turns", () => {
  const state = empty(fixtures);
  assert.equal(state.startDate,monday);
  assert.equal(state.fullWeekFrom,monday);
  assert.deepEqual(state.legacyRounds,[]);
  assert.equal(update(state,fixtures).rounds.length,1);
});
test("new edition does not open a current round after first kickoff", () => {
  const state = empty(fixtures,monday+" 20:31");
  assert.equal(state.startDate,"2026-12-28");
  assert.equal(update(state,fixtures,monday+" 20:31").rounds.length,0);
});
test("publishing recoveries before first kickoff adds matches and may only shorten cutoff", () => {
  const tuesday=fixtures[1], mondayMatch=fixtures[0], sunday=fixtures[3];
  const initial=update(empty([tuesday]),[tuesday]);
  const next=update(initial,[tuesday,mondayMatch,sunday]);
  assert.equal(next.rounds[0].closesAt,monday+" 20:30");
  assert.deepEqual(next.rounds[0].matches.map(m=>m.id),["monday","tuesday","sunday"]);
  const changed=update(next,[{...mondayMatch,time:"22:00"},tuesday,sunday],monday+" 19:00");
  assert.equal(changed.rounds[0].closesAt,monday+" 20:30");
  const frozen=update(changed,[mondayMatch,tuesday,sunday,fixtures[2]],monday+" 21:00");
  assert.deepEqual(frozen.rounds[0].matches.map(m=>m.id),["monday","tuesday","sunday"]);
});
test("a postponed frozen match stays in the round but becomes neutral", () => {
  const state = update(empty(fixtures),fixtures);
  const changed=fixtures.map(m=>m.id==="monday"?{...m,status:"postponed",date:"",time:""}:m);
  const next=update(state,changed,monday+" 21:00");
  assert.deepEqual(next.rounds[0].neutralIds,["monday"]);
  assert.equal(next.rounds[0].matches.length,4);
});
test("historical five-day rounds are not expanded retroactively when upgrading state", () => {
  const old=weeklyRound(fixtures,monday,false)!;
  const stored:SurvivorCalendarState={seasonId:"s",startDate:monday,legacyRounds:[],rounds:[old]};
  const next=update(stored,fixtures,monday+" 21:00");
  assert.equal(next.fullWeekFrom,"2026-12-28");
  assert.deepEqual(next.rounds,[old]);
  const future=update(next,[...fixtures,match("weekend-new","2027-01-03",2)],"2026-12-28 09:00");
  assert.deepEqual(future.rounds[1].matches.map(m=>m.id),["next","weekend-new"]);
});
test("existing recorded legacy choices keep their sporting round while migrating", () => {
  const past=match("historical","2026-12-14",1,{status:"played"});
  const entries=[{choices:{mw1:{matchId:past.id,matchweek:1}}}];
  const state=initialCalendarState({seasonId:"s",now:monday+" 10:00",matches:[past,...fixtures],entries,legacyStart:1,legacyCurrent:13});
  const next=updateCalendarState({state,now:monday+" 10:00",matches:[past,...fixtures],entries,reports:new Map(),legacyStart:1,legacyCurrent:13});
  assert.equal(next.legacyRounds?.[0].matches[0].id,"historical");
  assert.equal(next.rounds[0].number,20261221);
});

test("a previously loaded but empty open edition can adopt Sunday without reopening its cutoff", () => {
  const old=weeklyRound(fixtures,monday,false)!;
  const stored:SurvivorCalendarState={seasonId:"s",startDate:monday,legacyRounds:[],rounds:[old]};
  const next=update(stored,fixtures);
  assert.equal(next.fullWeekFrom,monday);
  assert.deepEqual(next.rounds[0].matches.map(m=>m.id),["monday","tuesday","saturday","sunday"]);
  assert.equal(next.rounds[0].closesAt,old.closesAt);
});
