import { test } from "vitest";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildAuthoritativeCalendarInput } from "../src/server/calendar/CalendarReorganizationValidator";
import { SPORTING_COLLECTIONS, validateProtectedCalendar, type ProtectedCalendarSnapshot, type CalendarSportingEvidence } from "../src/server/calendar/CalendarSportingProtection";
import { calendarValidationBaseline, type CalendarValidationCommand } from "../src/services/calendar/CalendarReorganizationValidation";
import { buildCalendarApplyWriteSet } from "../src/server/calendar/CalendarReorganizationApply";
import { calendarSuspensionDecision } from "../src/services/discipline/CalendarSuspensionOrder";
import type { DisciplinarySuspension } from "../src/types/DisciplinaryRecord";
import { assertWeeklyPredictionCutoffPreserved } from "../src/server/calendar/CalendarRoutineGameProtection";

const data = JSON.parse(readFileSync(process.env.LUDI_RECOVERY_FIXTURE || "tests/fixtures/ludi-league-one-recovery.json","utf8"));
const team = (name: string) => "team-" + data.activeTeams.indexOf(name);
const seasonId = "league-one-test";
const evidence: CalendarSportingEvidence = {
  version:"sporting-v1", activeOperations: [], rows: Object.fromEntries(SPORTING_COLLECTIONS.map(key=>[key, key === "matchweekAwards" ? [{id:"published12",data:{matchweek:12,status:"published"}}] : []])) as unknown as CalendarSportingEvidence["rows"], predictionRounds:[], replacementReferences:{}
};
const snap: ProtectedCalendarSnapshot = {
  seasonId, season:{status:"active",format:"single_round_robin",isCurrent:true,competitionId:"league-one"},
  competition:{id:"league-one",data:{name:"League One"}}, withdrawals:[],
  teamEntries:data.activeTeams.map((n:string)=>({id:team(n),data:{teamId:team(n),seasonId,status:"active"}})),
  teams:data.activeTeams.map((n:string)=>({id:team(n),data:{name:n}})),
  matches:data.seasonMatches.map((m:any)=>({id:m.id,data:{seasonId,matchType:"regularSeason",date:"2026-12-01",time:"21:30",status:m.status,published:m.published,matchweek:m.sportingWeek,calendarMatchweek:m.calendarWeek,homeTeamId:team(m.home),awayTeamId:team(m.away)}})),
  sporting:evidence
};
const draft: CalendarValidationCommand = {seasonId,targetMatchweek:13,includeIncompleteWeeks:true,baseline:"",plan:{
  moves:data.moves.map((m:any)=>({matchId:m.matchId,toMatchweek:m.toCalendarWeek})),
  fixtures:data.newFixtures.map((m:any)=>({matchweek:m.calendarWeek,homeTeamId:team(m.home),awayTeamId:team(m.away)})),replacedMatchIds:[]
}};
const command = {...draft,baseline:calendarValidationBaseline(buildAuthoritativeCalendarInput(snap,draft))};

test("League One: actual validator and write set preserve 83 existing identities, 5 moves, 8 recovery fixtures",()=>{
  const before=JSON.stringify(snap);
  const validated=validateProtectedCalendar(snap,command);
  assert.equal(validated.status,"valid",validated.issues.join(" "));
  assert.equal(validated.sporting?.fixtures.length,8);
  assert.ok(validated.sporting!.fixtures.every(f=>f.calendarRecovery===true));
  const set=buildCalendarApplyWriteSet(snap,{validation:command,reviewedSporting:JSON.stringify(validated.sporting)},"a".repeat(64));
  assert.equal(set.moves.length,5);assert.equal(set.fixtures.length,8);assert.equal(set.replacements.length,0);
  assert.ok(set.fixtures.every(f=>f.data.calendarRecovery===true&&f.data.published===false&&f.data.status==="postponed"&&f.data.date===""));
  assert.equal(JSON.stringify(snap),before);
});
test("chronological suspension allows two different matches in same stored week, never source or repeat",()=>{
  const matches=[{id:"source",date:"2026-12-14",time:"20:30",matchweek:13},{id:"first",date:"2026-12-15",time:"20:30",matchweek:13},{id:"second",date:"2026-12-16",time:"20:30",matchweek:13}];
  const s={sourceMatchId:"source",sourceMatchweek:13,servedMatchIds:["first"],servedMatchweeks:[13],servedMatches:1,reason:"directRed"} as DisciplinarySuspension;
  assert.equal(calendarSuspensionDecision(s,"second",matches),true);
  assert.equal(calendarSuspensionDecision(s,"first",matches),false);
  assert.equal(calendarSuspensionDecision(s,"source",matches),false);
  assert.equal(calendarSuspensionDecision({...s,servedMatches:2},"second",matches),false);
});
test("weekly prediction never extends locked cutoff",()=>{
  const rows=[{id:"a",data:{date:"2026-12-14",time:"20:30",published:true}}];
  assert.doesNotThrow(()=>assertWeeklyPredictionCutoffPreserved("game",["a"],"2026-12-14 20:30",rows,[{matchId:"a",patch:{date:"2026-12-21"}}]));
  assert.throws(()=>assertWeeklyPredictionCutoffPreserved("game",["a"],"2026-12-14 22:30",rows,[{matchId:"a",patch:{time:"21:30"}}]));
});
