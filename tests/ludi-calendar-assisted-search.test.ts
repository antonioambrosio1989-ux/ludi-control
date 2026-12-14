import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { prepareReorganization, searchReorganization, type ReorganizationPlan } from "../src/services/calendar/LudiCalendarReorganization";
import { calendarValidationBaseline } from "../src/services/calendar/CalendarReorganizationValidation";
import { assistedResult, parseCalendarAssistedSearchCommand, type CalendarAssistedSearchCommand } from "../src/services/calendar/CalendarAssistedSearch";
import { buildAuthoritativeCalendarInput, CalendarValidationBlocked, type CalendarRow } from "../src/server/calendar/CalendarReorganizationValidator";
import { SPORTING_COLLECTIONS, validateProtectedCalendar, type CalendarSportingEvidence, type ProtectedCalendarSnapshot } from "../src/server/calendar/CalendarSportingProtection";
import { searchSportingReorganization } from "../src/server/calendar/CalendarAssistedSearchEngine";
import { handleCalendarAssistedSearch } from "../src/server/calendar/CalendarAssistedSearchHttp";

const seasonId = "assisted-test", six = ["A", "B", "C", "D", "E", "F"], four = six.slice(0,4);
const row = (id: string, matchweek: number, homeTeamId: string, awayTeamId: string, played = true, extra: Record<string, unknown> = {}): CalendarRow => ({ id, data: {
  seasonId, matchweek, matchweekId: `mw${matchweek}`, matchType: "regularSeason", homeTeamId, awayTeamId, date: "2026-10-12", time: "21:30", status: played ? "played" : "scheduled", published: played,
  ...(played ? { homeScore: 3, awayScore: 2 } : {}), ...extra,
} });
function evidence(): CalendarSportingEvidence { return { version: "sporting-v1", activeOperations: [], rows: Object.fromEntries(SPORTING_COLLECTIONS.map(k => [k, []])) as unknown as CalendarSportingEvidence["rows"], predictionRounds: [], replacementReferences: {} }; }
function snapshot(teams = four, matches = [row("ab",1,"A","B"),row("cd",1,"C","D"),row("ac",2,"A","C"),row("bd",2,"B","D")]): ProtectedCalendarSnapshot {
  return { seasonId, season: { status: "active", format: "single_round_robin" }, competition: undefined, teamEntries: teams.map(id => ({ id, data: { teamId: id, seasonId, status: "active" } })), teams: teams.map(id => ({ id, data: { name: id } })), withdrawals: [], matches, sporting: evidence() };
}
function command(s = snapshot(), targetMatchweek = 3, includeIncompleteWeeks = false, extra: Partial<CalendarAssistedSearchCommand> = {}): CalendarAssistedSearchCommand {
  const c: CalendarAssistedSearchCommand = { seasonId, targetMatchweek, includeIncompleteWeeks, baseline: "", deep: false, allowReplacements: true, ...extra };
  return { ...c, baseline: calendarValidationBaseline(buildAuthoritativeCalendarInput(s,c)) };
}
const noRefs = async (ids: readonly string[]) => Object.fromEntries(ids.map(id => [id, [] as string[]]));
const unexpectedRefs = async () => { throw new Error("Unnecessary reference lookup"); };
function priorOverride() { return snapshot(six, [row("ac",1,"A","C"),row("be",1,"B","E"),row("df",1,"D","F"),row("ab",2,"A","B",false,{calendarMatchweek:3}),row("cd",2,"C","D",false)]); }
function referenceCase() { return snapshot(six, [row("BD",1,"D","B"),row("AE",1,"E","A"),row("CF",1,"C","F"),row("AB",3,"A","B",false),row("DF",3,"F","D",false),row("CE",3,"C","E",false),row("EF",4,"F","E",false),row("CD",4,"C","D",false)]); }
function crossCase() {
  const rows: CalendarRow[] = [];
  for (let week=0;week<3;week++) for (let i=0;i<3;i++) rows.push(row(`${week+1}-${i}`,week+1,six[i],six[3+(i+week)%3],week<2));
  return snapshot(six,rows);
}
const limits = { maxMoves: 5, maxNodes: 1_000_000, maxMs: 10000 };
const affected = (p: ReorganizationPlan) => p.moves.length+p.replacedMatchIds.length;
const review = (s: ProtectedCalendarSnapshot,c: CalendarAssistedSearchCommand,plan: ReorganizationPlan,refs: CalendarSportingEvidence["replacementReferences"] = {}) => validateProtectedCalendar({ ...s, sporting: { ...s.sporting!, replacementReferences: refs } },{ seasonId:c.seasonId,targetMatchweek:c.targetMatchweek,includeIncompleteWeeks:c.includeIncompleteWeeks,baseline:c.baseline,plan });
const request = (c: unknown,method="POST") => new Request("http://localhost/api/admin/calendar-reorganization/search", { method, ...(method==="POST"?{body:JSON.stringify(c)}:{}) });

describe("C4.2B – protected minimum-change search", () => {
  it("returns a zero-move solution for an ordinary open week, without changing its input", async () => {
    const s=snapshot(),c=command(s),before=JSON.stringify([s,c]);const result=await searchSportingReorganization(s,c,unexpectedRefs);
    assert.equal(result.status,"found");assert.ok(result.search?.plan);assert.equal(affected(result.search.plan),0);assert.equal(result.search.minimumChangesProven,true);assert.equal(review(s,c,result.search.plan).status,"valid");assert.equal(result.writeEnabled,false);assert.equal(JSON.stringify([s,c]),before);
  });
  it("rejects all zero-move sporting conflicts and finds the minimum valid one-move solution", async () => {
    const s=priorOverride(),c=command(s,3,true);const input=buildAuthoritativeCalendarInput(s,c),m=prepareReorganization(input);
    const structural=searchReorganization(m,limits);assert.ok(structural.plan);assert.equal(affected(structural.plan),0);assert.equal(review(s,c,structural.plan).status,"blocked");
    const r=await searchSportingReorganization(s,c,unexpectedRefs);assert.equal(r.status,"found");assert.ok(r.search?.plan);assert.equal(r.rejectedCandidates>0,true);assert.equal(affected(r.search.plan),1);assert.equal(r.search.minimumChangesProven,true);assert.deepEqual(r.search.plan.moves,[{matchId:"ab",toMatchweek:2}]);assert.equal(review(s,c,r.search.plan).status,"valid");
  });
  it("never returns a structurally valid but sportingly impossible triangulated schedule", async () => {
    const s=crossCase(),c=command(s,4);const structural=searchReorganization(prepareReorganization(buildAuthoritativeCalendarInput(s,c)),limits);assert.ok(structural.plan);const refs=await noRefs(structural.plan.replacedMatchIds);assert.equal(review(s,c,structural.plan,refs).status,"blocked");
    const r=await searchSportingReorganization(s,c,unexpectedRefs);assert.equal(r.status,"none");assert.equal(r.search?.plan,null);assert.ok(r.rejectedCandidates>0);assert.equal(r.search?.minimumChangesProven,false);
  });
  it("checks targeted replacement references and retries without a linked match", async () => {
    const s=referenceCase(),c=command(s,4,true),reads:string[][]=[];const first=await searchSportingReorganization(s,c,async ids=>{reads.push([...ids]);return noRefs(ids);});assert.equal(first.status,"found");assert.ok(first.search?.plan);assert.deepEqual(first.search.plan.replacedMatchIds,["CD"]);assert.deepEqual(reads,[["CD"]]);
    reads.length=0;const r=await searchSportingReorganization(s,c,async ids=>{reads.push([...ids]);return Object.fromEntries(ids.map(id=>[id,id==="CD"?["galleryAlbums"]:[]]));});assert.equal(r.status,"found");assert.ok(r.search?.plan);assert.deepEqual(r.search.plan.replacedMatchIds,["EF"]);assert.deepEqual(reads,[["CD"],["EF"]]);assert.equal(r.search.minimumChangesProven,true);assert.equal(r.rejectedCandidates,1);assert.equal(review(s,c,r.search.plan,{EF:[]}).status,"valid");
  });
  it("does not return a provisional candidate when actual reference evidence is missing", async () => {
    const s=referenceCase();await assert.rejects(()=>searchSportingReorganization(s,command(s,4,true),async()=>({})),/Verifica riferimenti sostituzione incompleta/);
  });
  it("fails closed if the reference reader fails or returns a malformed result", async () => {
    const s=referenceCase(),c=command(s,4,true);await assert.rejects(()=>searchSportingReorganization(s,c,async()=>{throw new Error("SDK error");}),/SDK error/);
    await assert.rejects(()=>searchSportingReorganization(s,c,async()=>({CD:"bad"} as unknown as Record<string,string[]>)),/Verifica riferimenti sostituzione incompleta/);
  });
  it("uses already verified references without rereading them", async () => {
    const s=referenceCase();s.sporting={...s.sporting!,replacementReferences:{CD:["lineupRequests"],EF:[]}};
    const r=await searchSportingReorganization(s,command(s,4,true),unexpectedRefs);assert.equal(r.status,"found");assert.deepEqual(r.search?.plan?.replacedMatchIds,["EF"]);
  });
  it("never replaces fixtures when replacements have been disabled", async () => {
    const s=referenceCase(),c=command(s,4,true,{allowReplacements:false});const r=await searchSportingReorganization(s,c,unexpectedRefs);
    if(r.search?.plan)assert.deepEqual(r.search.plan.replacedMatchIds,[]);else assert.equal(r.status,"none");
  });
  it("rejects stale baselines before any reference check", async () => {
    const s=snapshot(),c=command(s);const changed={...s,matches:s.matches.map((m,i)=>i===0?{...m,data:{...m.data,homeScore:9}}:m)};
    assert.equal((await searchSportingReorganization(changed,c,unexpectedRefs)).status,"stale");
  });
  it("blocks active operations and absent sporting evidence, even when a structural plan exists", async () => {
    const s=snapshot(),c=command(s);await assert.rejects(()=>searchSportingReorganization({...s,sporting:undefined},c,unexpectedRefs),/incompleta/);
    await assert.rejects(()=>searchSportingReorganization({...s,sporting:{...s.sporting!,activeOperations:["LIVE"]}},c,unexpectedRefs),/Operazioni in corso/);
  });
  it("does not treat malformed global sporting data as a merely rejected candidate", async () => {
    const s=snapshot();s.sporting={...s.sporting!,predictionRounds:[{id:"bad",data:{selectedMatchIds:"not-array"}}]};await assert.rejects(()=>searchSportingReorganization(s,command(s),unexpectedRefs),/Prediction non verificabile/);
  });
  it("rejects new fixtures in a closed sporting week, preserving the original evidence", async () => {
    const s=snapshot();s.sporting={...s.sporting!,rows:{...s.sporting!.rows,disciplinaryRecords:[{id:"p",data:{lastProcessedMatchweek:3,processedSourceMatchIds:["ab"]}}]}};
    const before=JSON.stringify(s);const r=await searchSportingReorganization(s,command(s),unexpectedRefs);assert.equal(r.status,"none");assert.equal(r.search?.plan,null);assert.ok(r.rejectedCandidates>0);assert.equal(JSON.stringify(s),before);
  });
  it("does not present an empty plan as a change to save", async () => {
    const s=snapshot();const r=await searchSportingReorganization(s,command(s,2),unexpectedRefs);assert.equal(r.status,"complete");assert.equal(r.search,undefined);
  });
  it("a stop from the constraint filter is a truncated search, not an impossibility proof", () => {
    const s=priorOverride(),c=command(s,3,true),model=prepareReorganization(buildAuthoritativeCalendarInput(s,c));const r=searchReorganization(model,{...limits,filterPlan:()=>"stop"});
    assert.equal(r.plan,null);assert.equal(r.truncated,true);assert.equal(r.minimumChangesProven,false);
  });
  it("preserves the tie order but considers higher cardinalities when the constraint rejects all smaller plans", () => {
    const s=priorOverride(),c=command(s,3,true),model=prepareReorganization(buildAuthoritativeCalendarInput(s,c));const r=searchReorganization(model,{...limits,filterPlan:p=>affected(p)===0?"reject":"accept"});
    assert.ok(r.plan);assert.equal(affected(r.plan),1);assert.equal(r.minimumChangesProven,true);
  });
});

describe("C4.2B – search command and HTTP boundary",()=>{
  it("accepts only exact search options, never a client candidate, status, budget or user",()=>{
    const c=command();assert.deepEqual(parseCalendarAssistedSearchCommand(c),c);
    for(const bad of [{...c,plan:{}},{...c,uid:"admin"},{...c,maxNodes:1e9},{...c,deep:"true"},{...c,targetMatchweek:0},{...c,targetMatchweek:101},{...c,baseline:"fake"},{...c,seasonId:"x/y"}])assert.throws(()=>parseCalendarAssistedSearchCommand(bad),/non valida/);
  });
  it("checks authorization before parsing or accessing data",async()=>{
    let called=false;const deps={authorize:async()=>{throw new Error("UNAUTHORIZED");},search:async()=>{called=true;return assistedResult("none");}};
    assert.equal((await handleCalendarAssistedSearch(request(null),deps)).status,401);assert.equal(called,false);
    assert.equal((await handleCalendarAssistedSearch(request(command()),{...deps,authorize:async()=>{throw new Error("FORBIDDEN");}})).status,403);assert.equal(called,false);
  });
  it("rejects malformed, oversized and non-POST requests without reading the database",async()=>{
    let called=false;const deps={authorize:async()=>{},search:async()=>{called=true;return assistedResult("none");}};
    assert.equal((await handleCalendarAssistedSearch(request({}),deps)).status,400);
    const req=new Request("http://localhost/search",{method:"POST",headers:{"content-length":"1048577"},body:"{}"});assert.equal((await handleCalendarAssistedSearch(req,deps)).status,413);
    assert.equal((await handleCalendarAssistedSearch(request(null,"GET"),deps)).status,405);assert.equal(called,false);
  });
  it("returns search results without write permission and distinguishes stale or blocked outcomes",async()=>{
    for(const status of ["found","none","complete","stale","blocked"] as const){const r=await handleCalendarAssistedSearch(request(command()),{authorize:async()=>{},search:async()=>assistedResult(status)});const body=await r.json();assert.equal(r.status,status==="stale"||status==="blocked"?409:200);assert.equal(body.status,status);assert.equal(body.readOnly,true);assert.equal(body.writeEnabled,false);assert.equal(r.headers.get("cache-control"),"no-store");}
  });
  it("fails closed on global validation and unexpected SDK errors",async()=>{
    const deps={authorize:async()=>{},search:async()=>{throw new CalendarValidationBlocked("LIVE");}};const blocked=await handleCalendarAssistedSearch(request(command()),deps);assert.equal(blocked.status,409);assert.match(JSON.stringify(await blocked.json()),/LIVE/);
    let logged=false;const unavailable=await handleCalendarAssistedSearch(request(command()),{...deps,search:async()=>{throw new Error("private SDK detail");},reportUnexpected:()=>{logged=true;}});assert.equal(unavailable.status,503);assert.equal(logged,true);assert.ok(!JSON.stringify(await unavailable.json()).includes("private SDK detail"));
  });
});
