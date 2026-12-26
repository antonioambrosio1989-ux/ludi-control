import { registerHooks } from "node:module";
import { test } from "node:test";
import assert from "node:assert/strict";
// Node 22.23 supports registerHooks; resolve TS source imports during this test.
registerHooks({resolve(specifier,context,next){
  try{return next(specifier,context);}catch(error){
    if(error.code==="ERR_MODULE_NOT_FOUND"&&specifier.startsWith(".")&&!specifier.endsWith(".ts"))
      return next(specifier+".ts",context);
    throw error;
  }
}});
const {projectOfficialPenaltySnapshot:project}=await import("../src/services/standings/OfficialPenaltySnapshot.ts");
const sid="league-one_2026-27";
const doc=(id,data)=>({id,data});
const match=(id,homeTeamId,awayTeamId,date,status="played",published=true)=>doc(id,{
  seasonId:sid,homeTeamId,awayTeamId,date,time:"20:30",status,published,matchweek:1,homeScore:1,awayScore:0});
const report=(id,homeScore,awayScore,status="played",winner)=>doc(id,{matchId:id,status:"published",data:{
  matchId:id,status,homeScore,awayScore,...(winner?{walkoverWinnerTeamId:winner}:{})}});
const rule={version:1,manual:[{teamId:"b",points:2}],automatic:{lastMatches:1,pointsPerLoss:3}};
function sample(){return {seasonId:sid,season:{format:"single_round_robin",competitionId:"league-one"},
  registry:{revision:1,policy:structuredClone(rule)},entries:["a","b","c"].map(id=>doc(id,{status:"active",teamId:id})),
  matches:[match("ab","a","b","2026-10-01"),match("bc","b","c","2026-10-08","walkover"),
    match("ac","a","c","","postponed",false)],
  reports:[report("ab",0,2),report("bc",0,6,"walkover","c"),report("unrelated",1,0)],
  registrations:[],ledgers:[],awards:[],closures:[]};}
test("tabellino legacy, risultato ufficiale prioritario, gara non pubblicata inclusa nel residuo",()=>{
  const result=project(sample());
  assert.deepEqual(result.deductions,[{teamId:"b",points:5}]);
  assert.deepEqual(result.evaluations,[{matchId:"bc",loserTeamId:"b",remainingIncludingMatch:1,points:3}]);
});
test("recupero non disputato impedisce la penalita anticipata",()=>{
  const s=sample();s.matches[0].data.status="postponed";s.reports.shift();
  assert.deepEqual(project(s).deductions,[{teamId:"b",points:2}]);
});
test("revoca tavolino: automatica scompare, manuale resta",()=>{
  const s=sample();s.matches[1].data.status="played";s.reports[1]=report("bc",0,6);
  assert.deepEqual(project(s).deductions,[{teamId:"b",points:2}]);
});
test("ritiro void_all: risultati esclusi, registrazione manuale conservata",()=>{
  const s=sample();s.registrations.push(doc("b",{seasonId:sid,teamId:"b",state:"active",effectsApplied:true,policy:"void_all",activationCommitId:"commit"}));
  const result=project(s);assert.deepEqual(result.deductions,[]);assert.deepEqual(result.effectiveTeamIds,["a","c"]);
  assert.deepEqual(result.registry.policy.manual,[{teamId:"b",points:2}]);
});
test("dati incoerenti bloccano: report orfano, documento non canonico, stato sconosciuto, gara doppia",()=>{
  const cases=[
    s=>s.reports.push(doc("orphan",{...report("orphan",1,0).data,seasonId:sid})),
    s=>s.reports.push(doc("wrong",report("ab",1,0).data)),
    s=>s.matches[2].data.status="unknown",
    s=>s.matches.push(match("dup","a","b","2026-10-10","scheduled",false)),
    s=>s.reports[1].data.data.walkoverWinnerTeamId="b",
    s=>s.registry.policy={version:1,manual:[{teamId:"unknown",points:1}]}
  ];for(const mutate of cases){const s=sample();mutate(s);assert.throws(()=>project(s));}
});
test("anteprima nuova regola non modifica registro, nessuna scrittura",()=>{
  const s=sample(),before=JSON.stringify(s);
  const result=project(s,{version:1,manual:[],automatic:{lastMatches:1,pointsPerLoss:7}});
  assert.deepEqual(result.deductions,[{teamId:"b",points:7}]);assert.equal(JSON.stringify(s),before);
  assert.equal(result.registry.revision,1);
});
