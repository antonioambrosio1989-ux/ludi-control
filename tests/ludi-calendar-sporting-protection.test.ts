import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { prepareReorganization, searchReorganization, type ReorganizationPlan } from "../src/services/calendar/LudiCalendarReorganization";
import { calendarValidationBaseline, type CalendarValidationCommand } from "../src/services/calendar/CalendarReorganizationValidation";
import { buildAuthoritativeCalendarInput, validateAuthoritativeCalendar, type CalendarRow } from "../src/server/calendar/CalendarReorganizationValidator";
import { SPORTING_COLLECTIONS, validateProtectedCalendar, type CalendarSportingEvidence, type ProtectedCalendarSnapshot, type SportingCollection } from "../src/server/calendar/CalendarSportingProtection";
import { readProtectedCalendarSnapshot } from "../src/server/calendar/CalendarSportingProtectionLoader";
import { handleCalendarValidation } from "../src/server/calendar/CalendarReorganizationValidationHttp";

const seasonId = "championship_2026-27";
const ids = ["A", "B", "C", "D"];
const row = (id: string, matchweek: number, homeTeamId: string, awayTeamId: string, patch: Record<string, unknown> = {}): CalendarRow => ({ id, data: { seasonId, matchweek, matchweekId: `mw${matchweek}`, matchType: "regularSeason", homeTeamId, awayTeamId, date: "2026-10-12", time: "21:30", status: "played", published: true, homeScore: 3, awayScore: 2, ...patch } });
const entries = (teams: string[]) => teams.map(id => ({ id, data: { seasonId, teamId: id, status: "active" } }));
const evidence = (): CalendarSportingEvidence => ({ version: "sporting-v1", activeOperations: [], rows: Object.fromEntries(SPORTING_COLLECTIONS.map(key => [key, []])) as unknown as CalendarSportingEvidence["rows"], predictionRounds: [], replacementReferences: {} });
const base = (): ProtectedCalendarSnapshot => ({ seasonId, season: { competitionId: "championship", status: "active", startYear: 2026, endYear: 2027, isCurrent: true }, competition: { id: "championship", data: { name: "Championship" } }, teamEntries: entries(ids), teams: ids.map(id => ({ id, data: { name: id } })), withdrawals: [], matches: [row("ab", 1, "A", "B"), row("cd", 1, "C", "D"), row("ac", 2, "A", "C"), row("bd", 2, "B", "D")], sporting: evidence() });
const draft = (): ReorganizationPlan => ({ moves: [{ matchId: "ab", toMatchweek: 3 }, { matchId: "cd", toMatchweek: 3 }], fixtures: [{ matchweek: 1, homeTeamId: "A", awayTeamId: "D" }, { matchweek: 1, homeTeamId: "B", awayTeamId: "C" }], replacedMatchIds: [] });
const swap = (): ReorganizationPlan => ({ moves: [{ matchId: "ab", toMatchweek: 2 }, { matchId: "cd", toMatchweek: 2 }, { matchId: "ac", toMatchweek: 1 }, { matchId: "bd", toMatchweek: 1 }], fixtures: [], replacedMatchIds: [] });
function command(s = base(), plan = draft(), targetMatchweek = 3): CalendarValidationCommand {
  const c: CalendarValidationCommand = { seasonId, targetMatchweek, plan, includeIncompleteWeeks: false, baseline: "" };
  return { ...c, baseline: calendarValidationBaseline(buildAuthoritativeCalendarInput(s, c)) };
}
function add(s: ProtectedCalendarSnapshot, key: SportingCollection, data: Record<string, unknown>, id = "guard"): ProtectedCalendarSnapshot {
  const e = s.sporting!;
  return { ...s, sporting: { ...e, rows: { ...e.rows, [key]: [...e.rows[key], { id, data: { seasonId, ...data } }] } } };
}
function assertBlocked(s: ProtectedCalendarSnapshot, c = command(s), phrase?: string) {
  const result = validateProtectedCalendar(s, c); assert.equal(result.status, "blocked"); assert.equal(result.writeEnabled, false); assert.equal(result.readOnly, true); assert.equal(result.sporting, undefined);
  if (phrase) assert.ok(result.issues.join(" ").includes(phrase), result.issues.join(" "));
}
function replacementCase() {
  const teams = ["A", "B", "C", "D", "E", "F"];
  const matches: CalendarRow[] = [];
  for (let week = 0; week < 3; week++) for (let i = 0; i < 3; i++) matches.push(row(`${week + 1}-${i}`, week + 1, teams[i], teams[3 + (i + week) % 3], week === 2 ? { status: "scheduled", published: false, homeScore: undefined, awayScore: undefined } : {}));
  const s = { ...base(), matches, teamEntries: entries(teams), teams: teams.map(id => ({ id, data: { name: id } })) };
  const initial = command(s, { moves: [], fixtures: [], replacedMatchIds: [] }, 4);
  const plan = searchReorganization(prepareReorganization(buildAuthoritativeCalendarInput(s, initial)), { maxMoves: 5, maxNodes: 1_000_000, maxMs: 10000 }).plan;
  assert.ok(plan && plan.replacedMatchIds.length);
  const c = command(s, plan, 4);
  s.sporting = { ...s.sporting!, replacementReferences: Object.fromEntries(plan.replacedMatchIds.map(id => [id, []])) };
  return { s, c, matchId: plan.replacedMatchIds[0] };
}

describe("C3C.2 - sporting projection and historical safeguards", () => {
  it("moves played games to MW3 without changing their sporting MW1 and assigns new games to sporting MW3", () => {
    const s = base(), c = command(s), original = JSON.stringify([s,c]);
    const result = validateProtectedCalendar(s, c);
    assert.equal(result.status, "valid", result.issues.join(" "));
    assert.equal(result.writeEnabled, false); assert.equal(result.sporting?.protectedThrough, 2);
    assert.deepEqual(result.sporting?.moves, [{ matchId: "ab", sportingMatchweek: 1, fromCalendarMatchweek: 1, calendarMatchweek: 3 }, { matchId: "cd", sportingMatchweek: 1, fromCalendarMatchweek: 1, calendarMatchweek: 3 }]);
    assert.deepEqual(result.sporting?.fixtures.map(f => [f.calendarMatchweek, f.sportingMatchweek, f.sportingMatchweekId]), [[1,3,"mw3"],[1,3,"mw3"]]);
    assert.equal(JSON.stringify([s,c]), original);
  });
  it("preserves source and served suspension weeks, processed IDs, original scores and published awards during a pure swap", () => {
    let s = add(base(), "disciplinaryRecords", { lastProcessedMatchweek: 2, processedSourceMatchIds: ["ab"], seasonYellowCards: 2 });
    s = add(s, "disciplinarySuspensions", { sourceMatchId: "ab", sourceMatchweek: 1, servedMatchIds: ["ac"], servedMatchweeks: [2], remainingMatches: 0 });
    s = add(s, "matchweekAwards", { matchweek: 1, goalOfTheWeek: { matchId: "ab", playerId: "p1" }, topFiveConfirmed: true });
    s = add(s, "officialCommunications", { matchweek: 2, status: "published" });
    s = add(s, "matchReports", { matchId: "ab", status: "published", data: { homeScore: 3, awayScore: 2 } });
    const before = JSON.stringify(s); const r = validateProtectedCalendar(s, command(s, swap(), 2));
    assert.equal(r.status, "valid", r.issues.join(" ")); assert.equal(r.sporting?.moves.length, 4); assert.equal(r.sporting?.fixtures.length, 0); assert.equal(JSON.stringify(s), before);
  });
  it("fails closed if sporting evidence is absent or incomplete", () => {
    const s = base(); assertBlocked({ ...s, sporting: undefined }, command(s), "incompleta");
    assertBlocked({ ...s, sporting: { ...s.sporting!, rows: {} as CalendarSportingEvidence["rows"] } }, command(s), "incompleta");
  });
  it("blocks active operations, even when the local calendar composition is valid", () => {
    const s = base(); for (const activeOperations of [["partite LIVE"], ["Player Merge"], ["elaborazione tabellini"], ["archivio storico"], ["generazione quiz"]]) {
      assertBlocked({ ...s, sporting: { ...s.sporting!, activeOperations } }, command(s), "Operazioni in corso");
    }
  });
  it("blocks newly introduced fixtures in weeks already processed by discipline", () => {
    for (const [key, data] of [["disciplinaryRecords", { lastProcessedMatchweek: 3 }], ["disciplinarySuspensions", { sourceMatchweek: 3 }], ["disciplinarySuspensions", { servedMatchweeks: [3] }]] as const) assertBlocked(add(base(), key, data), undefined, "MW sportiva protetta 3");
  });
  it("protects even a draft communication, awards or official sporting closure", () => {
    for (const key of ["officialCommunications", "matchweekAwards", "officialMatchweekClosures", "withdrawalWalkoverAwards"] as const) assertBlocked(add(base(), key, { matchweek: 3, status: "draft" }), undefined, "MW sportiva protetta 3");
  });
  it("protects Survivor choices for the sporting week regardless of calendar placement", () => {
    assertBlocked(add(base(), "gamesSurvivorEntries", { choices: { mw3: { matchweek: 3, matchId: "ab", teamId: "A" } } }), undefined, "MW sportiva protetta 3");
  });
  it("accepts Games V3 civil session references without treating dates as sporting weeks", () => {
    const s = add(base(), "gamesSurvivorEntries", { choices: { "week_2026-12-14": { matchweek: 20261214, sessionId: "week_2026-12-14", matchId: "ab", teamId: "A" } } });
    s.sporting = { ...s.sporting!, predictionRounds: [{ id: "modern", data: { championshipSeasonId: seasonId, matchweek: 20261214, sessionId: "week_2026-12-14", weekStart: "2026-12-14", selectedMatchIds: ["ab", "outside"] } }] };
    const before = JSON.stringify(s), r = validateProtectedCalendar(s, command(s));
    assert.equal(r.status, "valid", r.issues.join(" ")); assert.equal(r.sporting?.protectedThrough, 2);
    assert.equal(JSON.stringify(s), before);
  });
  it("rejects malformed or mismatched Games V3 evidence", () => {
    assertBlocked(add(base(), "gamesSurvivorEntries", { choices: { "week_2026-12-21": { matchweek: 20261214, sessionId: "week_2026-12-21", matchId: "ab", teamId: "A" } } }), undefined, "Survivor non verificabile");
    const s = base(); s.sporting = { ...s.sporting!, predictionRounds: [{ id: "modern", data: { championshipSeasonId: seasonId, matchweek: 20261214, sessionId: "week_2026-12-14", weekStart: "2026-12-21", selectedMatchIds: ["ab"] } }] };
    assertBlocked(s, undefined, "Prediction non verificabile");
  });
  it("preserves cross-competition Prediction match IDs without confusing the Championship round with their source week", () => {
    const s = base(); s.sporting = { ...s.sporting!, predictionRounds: [{ id: "other_mw8", data: { championshipSeasonId: "other", matchweek: 8, selectedMatchIds: ["ab", "outside"], competitionMatchIds: { championship: ["ab"], other: ["outside"] } } }] };
    const r = validateProtectedCalendar(s, command(s)); assert.equal(r.status, "valid", r.issues.join(" ")); assert.equal(r.sporting?.protectedThrough, 2);
    const before = JSON.stringify(s.sporting.predictionRounds); validateProtectedCalendar(s, command(s)); assert.equal(JSON.stringify(s.sporting.predictionRounds), before);
  });
  it("protects published Prediction round of this season and rejects malformed rounds", () => {
    const s = base(); s.sporting = { ...s.sporting!, predictionRounds: [{ id: "round3", data: { championshipSeasonId: seasonId, matchweek: 3, selectedMatchIds: ["outside"] } }] };
    assertBlocked(s, undefined, "MW sportiva protetta 3");
    s.sporting = { ...s.sporting, predictionRounds: [{ id: "bad", data: { selectedMatchIds: "not-array" } }] }; assertBlocked(s, undefined, "Prediction non verificabile");
  });
  it("blocks a sporting report with conflicting or missing match references", () => {
    assertBlocked(add(base(), "matchReports", { matchId: "ab", data: { matchweek: 3 } }), undefined, "discordante");
    assertBlocked(add(base(), "matchReports", { matchId: "missing" }), undefined, "senza partita");
  });
  it("blocks malformed suspension and Survivor histories instead of silently ignoring them", () => {
    assertBlocked(add(base(), "disciplinarySuspensions", { servedMatchweeks: "2" }), undefined, "scontate non verificabili");
    assertBlocked(add(base(), "gamesSurvivorEntries", { choices: { mw2: { matchweek: 3, matchId: "ab" } } }), undefined, "Survivor non verificabile");
  });
  it("blocks changes to a prepared withdrawal and a formal withdrawal ledger", () => {
    const s = base(); s.withdrawals = [{ id: "D", data: { seasonId, teamId: "D", state: "draft_pending_activation", effectsApplied: false } }];
    assertBlocked(s, undefined, "Ritiro in preparazione");
    assertBlocked(add(base(), "withdrawalEffectLedgers", { entries: [] }), undefined, "Registro effetti ritiro");
    const moved = add(base(), "withdrawalReviewSnapshots", { affectedMatchIds: ["ab"] }); assertBlocked(moved, command(moved, swap(), 2), "snapshot di ritiro");
  });
  it("does not assign new games to a sporting week already occupied by the same teams", () => {
    const s = base(); s.matches = [...s.matches, row("future-other", 3, "A", "D", { status: "scheduled", published: false, homeScore: undefined, awayScore: undefined, calendarMatchweek: 4 })];
    // Structural C2 already reserves A/D. This is intentionally a fail-closed regression at the full boundary.
    assert.notEqual(validateProtectedCalendar(s, command(s)).status, "valid");
  });
  it("keeps C3C.1 stale/invalid checks ahead of sporting approval", () => {
    const s = base(), c = command(s); const changed = { ...s, matches: s.matches.map(m => m.id === "ab" ? { ...m, data: { ...m.data, homeScore: 4 } } : m) };
    assert.equal(validateProtectedCalendar(changed,c).status, "stale");
    assert.equal(validateProtectedCalendar(s, command(s, { ...draft(), moves: [{ matchId: "invented", toMatchweek: 3 }] })).status, "invalid");
  });
  it("blocks a minimum C2 calendar proposal if it cannot also preserve complete sporting weeks", () => {
    const { s,c } = replacementCase();
    assert.equal(validateAuthoritativeCalendar(s,c).status, "valid");
    assertBlocked(s,c,"giornate sportive future complete");
  });
  it("accepts a safe replacement candidate when both future sporting weeks remain complete", () => {
    const teams = ["A","B","C","D","E","F"];
    const future = {status:"scheduled",published:false,homeScore:undefined,awayScore:undefined};
    const s: ProtectedCalendarSnapshot = {...base(),teamEntries:entries(teams),teams:teams.map(id=>({id,data:{name:id}})),matches:[
      row("ad",1,"A","D"),row("be",1,"B","E"),row("cf",1,"C","F"),
      row("ae",2,"A","E",future),row("bf",2,"B","F",future),row("cd",2,"C","D",future),
    ]};
    s.sporting={...s.sporting!,replacementReferences:{ae:[],bf:[]}};
    const plan: ReorganizationPlan = {moves:[],replacedMatchIds:["ae","bf"],fixtures:[
      {matchweek:2,homeTeamId:"A",awayTeamId:"B"},{matchweek:2,homeTeamId:"E",awayTeamId:"F"},
      {matchweek:3,homeTeamId:"A",awayTeamId:"F"},{matchweek:3,homeTeamId:"B",awayTeamId:"C"},{matchweek:3,homeTeamId:"D",awayTeamId:"E"},
    ]};
    const r=validateProtectedCalendar(s,command(s,plan,3));
    assert.equal(r.status,"valid",r.issues.join(" "));assert.deepEqual(r.sporting?.replacements,["ae","bf"]);assert.equal(r.sporting?.protectedThrough,1);
    assert.ok(r.sporting?.fixtures.every(f=>f.sportingMatchweek===f.calendarMatchweek));
  });
  it("blocks future replacement if any direct, cross-competition or missing reference verification exists", () => {
    const { s,c,matchId } = replacementCase();
    for (const label of ["matchReports", "galleryAlbums", "gamesPredictionSubmissions", "gamesVotingPolls", "lineupRequests"]) assertBlocked({ ...s, sporting: { ...s.sporting!, replacementReferences: { ...s.sporting!.replacementReferences, [matchId]: [label] } } },c,"riferimenti collegati");
    assertBlocked({ ...s, sporting: { ...s.sporting!, replacementReferences: {} } }, c, "incompleta");
  });
  it("blocks replacement if a published cross-competition Prediction round references it", () => {
    const { s,c,matchId } = replacementCase(); s.sporting = { ...s.sporting!, predictionRounds: [{ id: "other", data: { championshipSeasonId: "other", matchweek: 5, selectedMatchIds: [matchId] } }] };
    assertBlocked(s,c,"Sostituzione protetta");
  });
  it("blocks replacement of unrecognized extra match metadata and of a match with disciplinary history", () => {
    const { s,c,matchId } = replacementCase(); const extended = { ...s, matches: s.matches.map(m => m.id === matchId ? { ...m, data: { ...m.data, extraMetadata: true } } : m) };
    assertBlocked(extended,c,"Sostituzione protetta");
    assertBlocked(add(s,"disciplinaryRecords",{processedSourceMatchIds:[matchId]}),c,"Sostituzione protetta");
  });
});

// Adapter test: all reads occur on a single mocked transaction. No write methods exist.
function fakeDatabase(s: ProtectedCalendarSnapshot) {
  type Filter = { field: string; op: string; value: unknown };
  type Ref = { path: string; kind: "doc" | "query"; filters: Filter[]; count?: number; collection: (part: string) => Ref; doc: (part: string) => Ref; limit: (count: number) => Ref; where: (field: string, op: string, value: unknown) => Ref; select: (...args: string[]) => Ref; };
  const docs = new Map<string, Record<string, unknown>>(); const trace: string[] = [];
  if (s.season) docs.set(`seasons/${seasonId}`,s.season); if (s.competition) docs.set(`competitions/${s.competition.id}`,s.competition.data);
  for (const t of s.teams) docs.set(`teams/${t.id}`,t.data); for (const t of s.teamEntries) docs.set(`seasons/${seasonId}/teamEntries/${t.id}`,t.data); for (const t of s.withdrawals) docs.set(`seasons/${seasonId}/withdrawalRegistrations/${t.id}`,t.data); for (const m of s.matches) docs.set(`matches/${m.id}`,m.data);
  for (const key of SPORTING_COLLECTIONS) for (const r of s.sporting?.rows[key] ?? []) { const local = ["officialMatchweekClosures","withdrawalEffectLedgers","withdrawalWalkoverAwards","withdrawalReviewSnapshots","withdrawalActivationIntents"].includes(key); docs.set(`${local ? `seasons/${seasonId}/` : ""}${key}/${r.id}`, r.data); }
  for (const r of s.sporting?.predictionRounds ?? []) docs.set(`gamesPredictionRounds/${r.id}`,r.data);
  function ref(path: string, kind: Ref["kind"], filters: Filter[] = [], count?: number): Ref { return { path, kind, filters, count, collection: p=>ref(`${path}/${p}`,"query"), doc:p=>ref(`${path}/${p}`,"doc"), limit:n=>ref(path,kind,filters,n), where:(field,op,value)=>ref(path,kind,[...filters,{field,op,value}],count), select:()=>ref(path,kind,filters,count) }; }
  function document(path:string) { const data=docs.get(path); return { id:path.split("/").at(-1)!, exists: data!==undefined, data:()=>data }; }
  const fieldValue = (data: unknown, path: string) => path.split(".").reduce<unknown>((x,k)=>x && typeof x==="object" ? (x as Record<string,unknown>)[k] : undefined,data);
  const matches = (data:Record<string,unknown>, f:Filter) => {const v=fieldValue(data,f.field); return f.op==="==" ? v===f.value : f.op==="in" ? Array.isArray(f.value)&&f.value.includes(v) : f.op==="array-contains" ? Array.isArray(v)&&v.includes(f.value) : false;};
  const tx = { get: async (r:Ref) => { trace.push(r.path + (r.filters.length ? `:${r.filters.map(f=>f.field).join(",")}`:"")); if(r.kind==="doc") return document(r.path); const rows=[...docs.keys()].filter(p=>p.startsWith(`${r.path}/`)&&p.split("/").length===r.path.split("/").length+1).filter(p=>r.filters.every(f=>matches(docs.get(p)!,f))).slice(0,r.count); return {size:rows.length,empty:rows.length===0,docs:rows.map(document)}; }, getAll:async (...refs:Ref[])=>{trace.push(...refs.map(r=>r.path));return refs.map(r=>document(r.path));} };
  const db={collection:(p:string)=>ref(p,"query"),doc:(p:string)=>ref(p,"doc"),runTransaction:async(work:(txArg:typeof tx)=>unknown,options:{readOnly?:boolean})=>{assert.deepEqual(options,{readOnly:true});trace.push("READ_ONLY_TRANSACTION");return work(tx);}};
  return { db:db as unknown as Parameters<typeof readProtectedCalendarSnapshot>[0],docs,trace };
}
const request = (c: unknown) => new Request("http://localhost/api/admin/calendar-reorganization/validate", { method: "POST", body: JSON.stringify(c), headers: { "Content-Type": "application/json" } });
describe("C3C.2 - read-only protection loader and API", () => {
  it("reads sporting data in one read-only transaction and never reads outside the season except cross-competition guards", async () => {
    const s=add(base(),"disciplinaryRecords",{lastProcessedMatchweek:2,processedSourceMatchIds:["ab"]});const f=fakeDatabase(s),c=command(s);const before=JSON.stringify([...f.docs]);const read=await readProtectedCalendarSnapshot(f.db,c);
    assert.equal(f.trace.filter(t=>t==="READ_ONLY_TRANSACTION").length,1);assert.ok(f.trace.includes("disciplinaryRecords:seasonId"));assert.ok(f.trace.includes("gamesPredictionRounds"));assert.equal(validateProtectedCalendar(read,c).status,"valid");assert.equal(JSON.stringify([...f.docs]),before);
  });
  it("reads active live and publication/merge locks and fails closed before dependent reads", async () => {
    for (const [path,data] of [["liveCenterState/global",{active:true}],["matches/live",{seasonId:"other",status:"live"}],["finalStageMatches/live",{status:"live"}],["matchPublicationJobs/failed",{status:"failed"}],["playerMergeLocks/global",{}],["historicalArchiveLocks/global",{}],["gamesQuizGenerationLocks/q",{}]] as const) {
      const s=base(),f=fakeDatabase(s);f.docs.set(path,data);await assert.rejects(()=>readProtectedCalendarSnapshot(f.db,command(s)),/Operazioni in corso/);assert.ok(!f.trace.includes("gamesPredictionRounds"));
    }
  });
  it("finds a legacy tabellino or an orphan cross-competition Prediction submission before candidate replacement", async () => {
    const {s,c,matchId}=replacementCase();for(const [path,data] of [[`matchReports/${matchId}`,{status:"draft"}],["gamesPredictionSubmissions/other_ticket",{seasonId:"other",matchIds:[matchId]}],["gamesVotingPolls/p",{scorePrediction:{match:{id:matchId}}}],["lineupRequests/legacy",{matchId}]] as const){const f=fakeDatabase(s);f.docs.set(path,data);const read=await readProtectedCalendarSnapshot(f.db,c);assertBlocked(read,c,"riferimenti collegati");}
  });
  it("rejects bounded registry overflow instead of silently truncating", async () => {
    const s=base(),f=fakeDatabase(s);for(let i=0;i<2001;i++)f.docs.set(`disciplinaryRecords/record-${i}`,{seasonId});await assert.rejects(()=>readProtectedCalendarSnapshot(f.db,command(s)),/oltre il limite/);
    const g=fakeDatabase(s);for(let i=0;i<1501;i++)g.docs.set(`gamesPredictionRounds/round-${i}`,{selectedMatchIds:[]});await assert.rejects(()=>readProtectedCalendarSnapshot(g.db,command(s)),/oltre il limite/);
  });
  it("does not read sporting guards for stale plans", async () => {const s=base(),f=fakeDatabase(s),c=command(s);f.docs.set("matches/ab",{...s.matches[0].data,homeScore:99});const read=await readProtectedCalendarSnapshot(f.db,c);assert.equal(validateProtectedCalendar(read,c).status,"stale");assert.ok(!f.trace.includes("gamesPredictionRounds"));});
  it("returns sporting projection to authorized API callers while retaining writeEnabled false",async()=>{const s=base(),f=fakeDatabase(s),c=command(s);const r=await handleCalendarValidation(request(c),{authorize:async()=>({uid:"admin"}),readSnapshot:(_id,x)=>readProtectedCalendarSnapshot(f.db,x),validateSnapshot:validateProtectedCalendar});const body=await r.json();assert.equal(r.status,200);assert.equal(body.sporting.version,"sporting-v1");assert.equal(body.writeEnabled,false);assert.equal(body.readOnly,true);assert.equal(r.headers.get("cache-control"),"no-store");});
  it("rejects unauthorized calls before reading and sporting-guard exceptions with HTTP 409",async()=>{const s=base(),f=fakeDatabase(s),c=command(s);const deps={authorize:async()=>({uid:"admin"}),readSnapshot:(_id:string,x:CalendarValidationCommand)=>readProtectedCalendarSnapshot(f.db,x),validateSnapshot:validateProtectedCalendar};const denied=await handleCalendarValidation(request(c),{...deps,authorize:async()=>{throw new Error("UNAUTHORIZED");}});assert.equal(denied.status,401);assert.equal(f.trace.length,0);f.docs.set("liveCenterState/global",{active:true});const blocked=await handleCalendarValidation(request(c),deps);assert.equal(blocked.status,409);assert.equal((await blocked.json()).writeEnabled,false);});
});
