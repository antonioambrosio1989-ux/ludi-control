import { registerHooks } from "node:module";
import { test } from "node:test";
import assert from "node:assert/strict";
// Node 22.23 supports registerHooks; resolve TS source imports during this test.
registerHooks({resolve(specifier,context,next){
  if(specifier.startsWith("@/")) return next(new URL("../"+specifier.slice(2)+".ts",import.meta.url).href,context);
  try{return next(specifier,context);}catch(error){
    if(error.code==="ERR_MODULE_NOT_FOUND"&&specifier.startsWith(".")&&!specifier.endsWith(".ts"))
      return next(specifier+".ts",context);
    throw error;
  }
}});
const {buildOfficialPenaltyStandings:build,penaltyDeductionsForMatches:subset}=await import("../src/services/standings/OfficialPenaltyStandings.ts");
const {parseOfficialPenaltyStandings:parse}=await import("../src/services/standings/OfficialPenaltyStandingsClient.ts");
const {buildPenaltyLegend}=await import("../src/services/standings/StandingsPenalties.ts");
const sid="league-one_2026-27";
const doc=(id,data)=>({id,data});
const match=(id,homeTeamId,awayTeamId,date,status="played",published=true)=>doc(id,{
  seasonId:sid,homeTeamId,awayTeamId,date,time:"20:30",status,published,matchweek:id==="bc"?2:1,homeScore:1,awayScore:0});
const report=(id,homeScore,awayScore,status="played",winner)=>doc(id,{matchId:id,status:"published",data:{
  matchId:id,status,homeScore,awayScore,...(winner?{walkoverWinnerTeamId:winner}:{})}});
const rule={version:1,manual:[{teamId:"b",points:2}],automatic:{lastMatches:1,pointsPerLoss:3}};
function sample(){return {seasonId:sid,season:{format:"single_round_robin",competitionId:"league-one"},
  registry:{revision:1,policy:structuredClone(rule)},entries:["a","b","c"].map(id=>doc(id,{status:"active",teamId:id})),
  matches:[match("ab","a","b","2026-10-01"),match("bc","b","c","2026-10-08","walkover"),
    match("ac","a","c","","postponed",false)],
  reports:[report("ab",0,2),report("bc",0,6,"walkover","c"),report("unrelated",1,0)],
  registrations:[],ledgers:[],awards:[],closures:[]};}


const {selectClosureStandings:select,getTitlePlayoffCandidateTeamIds:candidates,assertPenaltyTitleEligibility:eligible,assertClosureProjectionUnchanged:unchanged}=await import("../src/services/season/PenaltyAwareSeasonClosure.ts");
const registration=["a","b","c"].map(teamId=>({teamId,status:"active"}));
const noLegacy=()=>{throw Error("fallback non consentito");};
function complete(){
 const s=sample();
 s.matches[2]=match("ac","a","c","2026-10-15");
 s.reports.push(report("ac",3,0));
 s.registry.policy.manual=[{teamId:"b",points:1}];
 s.registry.policy.automatic={lastMatches:0,pointsPerLoss:0};
 return s;
}
const final=s=>select(build(s,true),["a","b","c"],noLegacy);
test("nessuna policy: conserva la classifica legacy senza alterarla",()=>{
 const value=[];assert.equal(select(null,[],()=>value),value);
});
test("la penalizzazione cambia il campione e può provocare o annullare lo spareggio",()=>{
 const s=complete();
 // A, B and C have one win each. A and C lead after B deduction.
 assert.deepEqual(final(s).map(r=>[r.teamId,r.points]),[["c",3],["a",3],["b",2]]);
 assert.deepEqual(candidates(final(s)),["c","a"]);
 s.registry.policy.manual.push({teamId:"c",points:1});
 assert.equal(final(s)[0].teamId,"a");assert.equal(candidates(final(s)),undefined);
 s.registry.policy.manual=[];assert.deepEqual(candidates(final(s)),["c","a"]);
});
test("tavolino automatico: stesso punteggio netto ufficiale, senza sanzione doppia",()=>{
 const s=complete();s.registry.policy.automatic={lastMatches:1,pointsPerLoss:3};
 assert.equal(final(s).find(r=>r.teamId==="b").points,-1);
});
test("calendario incompleto, gara live o non pubblicata non consente chiusura",()=>{
 for(const mode of ["missing","postponed","live","unpublished"]){
  const s=complete();
  s.reports=s.reports.filter(r=>r.id!=="ac");
  if(mode==="missing")s.matches.pop();
  else if(mode==="unpublished"){s.matches[2].data.published=false;s.reports.push(report("ac",3,0));}
  else s.matches[2].data.status=mode;
  assert.throws(()=>final(s));
 }
 const s=complete(),projection=build(s,true);delete projection.history;
 assert.throws(()=>select(projection,["a","b","c"],noLegacy));
 s.season.format="double_round_robin";
 assert.throws(()=>select(build(s,true),["a","b","c"],noLegacy));
});
test("ritiro void_all: chiusura solo con tutti gli incroci tra squadre effettive",()=>{
 const s=complete();s.registrations.push(doc("b",{seasonId:sid,teamId:"b",state:"active",effectsApplied:true,policy:"void_all",activationCommitId:"commit"}));
 const p=build(s,true),rows=final(s);
 assert.deepEqual(rows.map(r=>r.teamId),["a","c"]);
 assert.deepEqual(p.eligibleTeamIds,["a","c"]);
 eligible(p,rows,candidates(rows),registration,[]);
});
test("spareggio incongruente o squadra non attiva blocca, senza promuovere altri",()=>{
 const s=complete(),p=build(s,true),rows=final(s),ids=candidates(rows);
 eligible(p,rows,ids,registration,[{homeTeamId:"a",awayTeamId:"c"}]);
 assert.throws(()=>eligible(p,rows,ids,registration,[{homeTeamId:"b",awayTeamId:"c"}]));
 assert.throws(()=>eligible(p,rows,undefined,registration,[{homeTeamId:"a",awayTeamId:"c"}]));
 assert.throws(()=>eligible({...p,eligibleTeamIds:["a","b"]},rows,ids,registration,[]));
 assert.throws(()=>eligible(p,rows,ids,registration.map(r=>r.teamId==="c"?{...r,status:"withdrawn"}:r),[]));
});
test("parita multipla: differenza reti al confine non risolta blocca lo spareggio",()=>{
 const rows=final(complete()).map(r=>({...r,points:3,goalDifference:0}));
 assert.throws(()=>candidates(rows));
});
test("lettura fresca e metadati idoneita: nessun fallback su risposta incompleta",async()=>{
 const p=build(complete(),true),parsed=parse({seasonId:sid,verified:true,penaltyStandings:p},sid,true);
 assert.deepEqual(parsed,p);
 for(const roundsPerPair of [undefined,0,3,"1"]){
  const bad={...p,roundsPerPair};
  assert.throws(()=>parse({seasonId:sid,verified:true,penaltyStandings:bad},sid,true));
  assert.throws(()=>select(bad,["a","b","c"],noLegacy));
 }
 for(const ids of [undefined,["a","a"],["a","other"]]){
  assert.throws(()=>parse({seasonId:sid,verified:true,penaltyStandings:{...p,eligibleTeamIds:ids}},sid,true));
 }
 await unchanged(p,async()=>structuredClone(p));
 await assert.rejects(unchanged(p,async()=>null));
 await assert.rejects(unchanged(null,async()=>p));
 await assert.rejects(unchanged(p,async()=>{throw Error("offline");}));
});

test("integrazione: preparazione e chiusura usano la stessa proiezione, verifica prima di scrivere",async()=>{
 const {readFileSync}=await import("node:fs");
 const closure=readFileSync(new URL("../src/services/season/SeasonClosureService.ts",import.meta.url),"utf8");
 const creation=readFileSync(new URL("../src/services/season/TitlePlayoffCreationService.ts",import.meta.url),"utf8");
 assert.ok(!closure.includes("season.format"));
 assert.equal((closure.match(/selectClosureStandings\(officialPenaltyStandings/g)||[]).length,2);
 assert.equal((closure.match(/assertPenaltyTitleEligibility\(officialPenaltyStandings/g)||[]).length,2);
 assert.ok(closure.indexOf("await assertClosureProjectionUnchanged(")<closure.indexOf("await PlayerAchievementsService.assignRegularSeasonChampion("));
 assert.ok(creation.indexOf("const currentPreparation = await SeasonClosureService.prepareRegularSeasonClosure(")<creation.indexOf("const matchId ="));
});

test("andata e ritorno: formato caricato dal server, entrambe le gare obbligatorie",()=>{
 const s=complete();s.season.format="double_round_robin";
 const p=build(s,true);assert.equal(p.roundsPerPair,2);
 assert.throws(()=>select(p,["a","b","c"],noLegacy));
 for(const [id,home,away,date] of [["ba","b","a","2026-11-01"],["cb","c","b","2026-11-08"],["ca","c","a","2026-11-15"]]){
  s.matches.push(match(id,home,away,date));s.reports.push(report(id,1,0));
 }
 assert.ok(final(s).every(row=>row.played===4));
});
