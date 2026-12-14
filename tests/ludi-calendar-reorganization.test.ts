import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { optimizeLudiSchedule } from "../src/services/calendar/LudiScheduleOptimizer";
import {
  prepareReorganization, searchReorganization, validateReorganization,
  type ReorganizationMatch, type ReorganizationInput, type ReorganizationPlan,
} from "../src/services/calendar/LudiCalendarReorganization";
import { LUDI_HISTORICAL_BYE_TEAM_ID as BYE } from "../src/services/calendar/LudiHistoricalByes";

const teams = ["A", "B", "C", "D"];
const match = (id: string, matchweek: number, homeTeamId: string, awayTeamId: string,
  extras: Partial<ReorganizationMatch> = {}): ReorganizationMatch => ({
  id, matchweek, homeTeamId, awayTeamId, status: "played", published: true,
  date: "2026-10-12", time: "21:30", homeScore: 3, awayScore: 2, ...extras,
});
const base = (matches: ReorganizationMatch[], targetMatchweek = 3, extra: Partial<ReorganizationInput> = {}): ReorganizationInput => ({
  teamIds: teams, withdrawnTeamIds: [], matches, targetMatchweek, ...extra,
});
const plan = (moves: ReorganizationPlan["moves"] = [], fixtures: ReorganizationPlan["fixtures"] = [], replacedMatchIds: string[] = []): ReorganizationPlan => ({moves,fixtures,replacedMatchIds});
const twoWeeks = () => [match("ab",1,"A","B"),match("cd",1,"C","D"),match("ac",2,"A","C"),match("bd",2,"B","D")];
const limits = { maxMoves: 5, maxNodes: 1_000_000, maxMs: 10_000 };
const crossHistory = (lastUnplayed: boolean) => {
  const six = ["A","B","C","D","E","F"];
  const matches: ReorganizationMatch[] = [];
  for (let week=0;week<3;week++) for (let i=0;i<3;i++) {
    matches.push(match(`${week+1}-${i}`,week+1,six[i],six[3+(i+week)%3],
      lastUnplayed && week === 2 ? {status:"scheduled",published:false,homeScore:undefined,awayScore:undefined} : {}));
  }
  return base(matches,4,{teamIds:six});
};

describe("C2 – Riorganizzazione Matchweek (sola anteprima)", () => {
  it("sposta due gare giocate in una nuova giornata e ricompone la precedente senza mutare i match originali", () => {
    const input=base(twoWeeks()); const before=JSON.stringify(input);
    const model=prepareReorganization(input);
    const draft=plan([{matchId:"ab",toMatchweek:3},{matchId:"cd",toMatchweek:3}],
      [{matchweek:1,homeTeamId:"A",awayTeamId:"D"},{matchweek:1,homeTeamId:"B",awayTeamId:"C"}]);
    assert.deepEqual(validateReorganization(model,draft),[]);
    assert.equal(JSON.stringify(input),before);
    assert.equal(model.movable.find(e=>e.id==="ab")?.homeScore,3);
  });
  it("rifiuta uno spostamento parziale con squadre mancanti e duplicazioni", () => {
    const model=prepareReorganization(base(twoWeeks()));
    const issues=validateReorganization(model,plan([{matchId:"ab",toMatchweek:2}]));
    assert.ok(issues.some(e=>e.includes("due volte")));
    assert.ok(issues.some(e=>e.includes("mancanti")));
  });
  it("rifiuta due spostamenti per lo stesso ID e ID inventati", () => {
    const model=prepareReorganization(base(twoWeeks()));
    assert.ok(validateReorganization(model,plan([{matchId:"ab",toMatchweek:2},{matchId:"ab",toMatchweek:3},{matchId:"not-real",toMatchweek:3}])).filter(e=>e.includes("Spostamento non valido")).length>=2);
  });
  it("rifiuta nuovi accoppiamenti già presenti anche a squadre invertite", () => {
    const model=prepareReorganization(base(twoWeeks()));
    assert.ok(validateReorganization(model,plan([],[{matchweek:3,homeTeamId:"B",awayTeamId:"A"}])).some(e=>e.includes("Accoppiamento")));
  });
  it("quando esiste un normale abbinamento restituisce zero modifiche", () => {
    const model=prepareReorganization(base(twoWeeks()));
    const result=searchReorganization(model,limits);
    assert.ok(result.plan); assert.equal(result.plan.moves.length,0); assert.equal(result.plan.replacedMatchIds.length,0);
    assert.equal(result.minimumChangesProven,true); assert.deepEqual(validateReorganization(model,result.plan),[]);
  });
  it("dimostra che due triangoli residui non si possono completare spostando solo gare giocate", () => {
    const model=prepareReorganization(crossHistory(false));
    const result=searchReorganization(model,limits);
    assert.equal(result.plan,null); assert.equal(result.truncated,false);
  });
  it("trova una ricomposizione minima di due gare esistenti, solo non disputate, nel caso di triangoli residui", () => {
    const input=crossHistory(true); const before=JSON.stringify(input);
    const ordinary = optimizeLudiSchedule({ teamIds: [...input.teamIds], matches: input.matches, targetMatchweek: 4, weekStart: "2026-11-02", availability: {}, salt: 1 });
    assert.equal(ordinary.signature,null); assert.equal(ordinary.missingFixturePlan.complete,false);
    const model=prepareReorganization(input);
    const result=searchReorganization(model,limits);
    assert.ok(result.plan); assert.equal(result.minimumChangesProven,true);
    assert.equal(result.plan.moves.length+result.plan.replacedMatchIds.length,2);
    assert.ok(result.plan.replacedMatchIds.length>0);
    assert.ok([...result.plan.moves.map(m=>m.matchId),...result.plan.replacedMatchIds].every(id=>id.startsWith("3-")));
    assert.deepEqual(validateReorganization(model,result.plan),[]);
    assert.equal(JSON.stringify(input),before);
    const lower=searchReorganization(model,{...limits,maxMoves:1}); assert.equal(lower.plan,null);
  });
  it("rispetta la scelta di vietare sostituzioni di partite non disputate", () => {
    const model=prepareReorganization(crossHistory(true));
    const result=searchReorganization(model,{...limits,allowReplacements:false});
    assert.equal(result.plan,null); assert.equal(result.truncated,false);
  });
  it("non consente sostituzioni di gare giocate, pubblicate o con punteggio", () => {
    const model=prepareReorganization(base([match("ab",1,"A","B"),match("cd",1,"C","D",{status:"scheduled",published:true,homeScore:undefined,awayScore:undefined}),match("ac",2,"A","C",{status:"scheduled",published:false,homeScore:0,awayScore:0}),match("bd",2,"B","D",{status:"postponed",published:false,homeScore:undefined,awayScore:undefined})]));
    assert.deepEqual(model.movable.filter(e=>e.canReplace).map(e=>e.id),["bd"]);
    for (const id of ["ab","cd","ac"]) assert.ok(validateReorganization(model,plan([],[],[id])).some(e=>e.includes("Sostituzione non consentita")));
    assert.ok(validateReorganization(model,plan([{matchId:"bd",toMatchweek:3}],[],["bd"])).some(e=>e.includes("Spostamento non valido")));
  });
  it("mantiene fisse giornate live e riposi espliciti", () => {
    const input=base([match("live",1,"A","B",{status:"live"}),match("cd",1,"C","D"),match("ac",2,"A","C"),match("bd",2,"B","D")]);
    const model=prepareReorganization(input);
    assert.ok(model.lockedWeeks.some(w=>w.matchweek===1)); assert.ok(!model.movable.some(e=>e.week===1));
  });
  it("mantiene il riposo storico e ne assegna uno solo a squadra idonea nella nuova giornata", () => {
    const model=prepareReorganization(base([match("ab",1,"A","B"),match("cd",1,"C","D"),match("bye",1,"E",BYE,{status:"cancelled",published:false,homeScore:undefined,awayScore:undefined})],2,{teamIds:[...teams,"E"]}));
    assert.ok(!model.movable.some(e=>e.id==="bye")); assert.ok(!model.eligibleByes.has("E"));
    const result=searchReorganization(model,limits); assert.ok(result.plan);
    const rest=result.plan.fixtures.filter(f=>f.awayTeamId===BYE); assert.equal(rest.length,1); assert.notEqual(rest[0].homeTeamId,"E");
    assert.deepEqual(validateReorganization(model,result.plan),[]);
  });
  it("tratta partita giocata contro ritirata e overlay del riposo come un solo partecipante fisso", () => {
    const input=base([match("ab",1,"A","B"),match("cd",1,"C","D"),match("ex",1,"E","X"),match("virtual",1,"E",BYE,{status:"cancelled",published:false})],2,{teamIds:[...teams,"E"],withdrawnTeamIds:["X"]});
    const model=prepareReorganization(input);
    assert.ok(model.weeks.some(w=>w.number===1 && w.byeTeam==="E")); assert.ok(!model.movable.some(e=>e.id==="ex" || e.id==="virtual"));
    const result=searchReorganization(model,limits); assert.ok(result.plan); assert.deepEqual(validateReorganization(model,result.plan),[]);
  });
  it("giornata incompleta protetta salvo inclusione esplicita, senza inventare riposi", () => {
    const input=base([match("ab",1,"A","B")],2);
    assert.ok(prepareReorganization(input).lockedWeeks.some(w=>w.matchweek===1));
    const model=prepareReorganization({...input,includeIncompleteWeeks:true}); assert.ok(model.weeks.some(w=>w.number===1));
    const result=searchReorganization(model,limits); assert.ok(result.plan); assert.deepEqual(validateReorganization(model,result.plan),[]);
  });
  it("blocca trasferimento tra andata e ritorno e genera ritorno con casa/trasferta invertite", () => {
    const model=prepareReorganization(base(twoWeeks(),3,{format:"double_round_robin",firstReturnMatchweek:3}));
    assert.equal(model.format,"return"); assert.equal(model.movable.length,0);
    assert.ok(validateReorganization(model,plan([{matchId:"ab",toMatchweek:3}])).some(e=>e.includes("Spostamento non valido")));
    const good=plan([],[{matchweek:3,homeTeamId:"B",awayTeamId:"A"},{matchweek:3,homeTeamId:"D",awayTeamId:"C"}]);
    assert.deepEqual(validateReorganization(model,good),[]);
    const bad=plan([],[{matchweek:3,homeTeamId:"A",awayTeamId:"B"},{matchweek:3,homeTeamId:"D",awayTeamId:"C"}]);
    assert.ok(validateReorganization(model,bad).some(e=>e.includes("casa/trasferta")));
    assert.ok(validateReorganization(model,plan([],[{matchweek:3,homeTeamId:"A",awayTeamId:"D"},{matchweek:3,homeTeamId:"B",awayTeamId:"C"}])).some(e=>e.includes("Accoppiamento")));
    const result=searchReorganization(model,limits); assert.ok(result.plan); assert.deepEqual(validateReorganization(model,result.plan),[]);
  });
  it("esclude le fasi finali dal calendario regolare e conserva le gare future riservate", () => {
    const input=base([...twoWeeks(),match("playoff",3,"A","D",{matchType:"titlePlayoff"})]);
    assert.ok(searchReorganization(prepareReorganization(input),limits).plan);
    const future=prepareReorganization(base([...twoWeeks(),match("future",4,"A","D")],3));
    assert.ok(!future.movable.some(e=>e.id==="future"));
    assert.ok(validateReorganization(future,plan([],[{matchweek:3,homeTeamId:"A",awayTeamId:"D"}])).some(e=>e.includes("Accoppiamento")));
  });
  it("blocca dati duplicati o un girone senza confine verificabile", () => {
    const a=prepareReorganization(base([...twoWeeks(),match("dup",4,"B","A")])); assert.ok(a.errors.length>0); assert.equal(searchReorganization(a,limits).plan,null);
    const b=prepareReorganization(base(twoWeeks(),3,{format:"double_round_robin"})); assert.ok(b.errors.length>0);
  });
  it("non presenta una ricerca interrotta come impossibilità dimostrata", () => {
    const result=searchReorganization(prepareReorganization(crossHistory(true)),{...limits,maxNodes:1});
    assert.equal(result.plan,null); assert.equal(result.truncated,true); assert.equal(result.minimumChangesProven,false);
  });
  it("non reinventa lo stesso accoppiamento con un ID diverso dopo sostituzione", () => {
    const model=prepareReorganization(crossHistory(true)); const e=model.movable.find(x=>x.canReplace)!;
    assert.ok(validateReorganization(model,plan([],[{matchweek:e.week,homeTeamId:e.a,awayTeamId:e.b}],[e.id])).some(msg=>msg.includes("va spostato")));
  });
});
