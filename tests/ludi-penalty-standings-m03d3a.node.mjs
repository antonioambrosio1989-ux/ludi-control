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

test("nessun registro: conserva esattamente il percorso legacy",()=>{const s=sample();delete s.registry;assert.equal(build(s),null);assert.equal(parse({seasonId:sid,verified:true,penaltyStandings:null},sid),null);});
test("punti netti, ordinamento, differenza reti e partite inalterate",()=>{
 const s=sample(),before=JSON.stringify(s);
 const result=build(s);assert.deepEqual(result.rows.map(r=>[r.teamId,r.points,r.penaltyPoints??0]),[["c",3,0],["a",0,0],["b",-2,5]]);
 const b=result.rows.find(r=>r.teamId==="b");assert.deepEqual([b.played,b.won,b.drawn,b.lost,b.goalsFor,b.goalsAgainst,b.goalDifference],[2,1,0,1,2,6,-4]);assert.equal(JSON.stringify(s),before);
 assert.deepEqual(parse({seasonId:sid,verified:true,penaltyStandings:result},sid),result);
});
test("recupero non disputato impedisce sanzione automatica; revoca tavolino",()=>{
 let s=sample();s.matches[0].data.status="postponed";s.reports.shift();assert.equal(build(s).rows.find(r=>r.teamId==="b").penaltyPoints,2);
 s=sample();s.matches[1].data.status="played";s.reports[1]=report("bc",0,6);assert.equal(build(s).rows.find(r=>r.teamId==="b").penaltyPoints,2);
});
test("ritiro void_all: la penalizzazione resta nel registro ma non compare nella classifica",()=>{
 const s=sample();s.registrations.push(doc("b",{seasonId:sid,teamId:"b",state:"active",effectsApplied:true,policy:"void_all",activationCommitId:"commit"}));
 assert.deepEqual(build(s).rows.map(r=>r.teamId),["a","c"]);
});
test("confronto storico: regola manuale retroattiva, automatica solo dopo la gara",()=>{
 const manual=[{teamId:"b",points:2}],evaluations=[{matchId:"bc",loserTeamId:"b",remainingIncludingMatch:1,points:3}];
 assert.deepEqual([...subset(manual,evaluations,["a","b","c"],new Set(["ab"]))],[["b",2]]);
 assert.deepEqual([...subset(manual,evaluations,["a","b","c"],new Set(["ab","bc"]))],[["b",5]]);
 const result=build(sample());assert.equal(result.movement.c,"up");assert.equal(result.movement.b,"down");
});
test("asterischi raggruppati per totale crescente, senza duplicati",()=>{
 const result=buildPenaltyLegend([{teamId:"a",penaltyPoints:6},{teamId:"b",penaltyPoints:2},{teamId:"c",penaltyPoints:2},{teamId:"d",penaltyPoints:3},{teamId:"e"}]);
 assert.deepEqual(result.legend,[{points:2,marker:"*"},{points:3,marker:"**"},{points:6,marker:"***"}]);assert.equal(result.byTeam.get("b"),result.byTeam.get("c"));assert.equal(result.byTeam.has("e"),false);
});
test("risposta mancante, fuori scope, doppia, non netta o non ordinata non autorizza fallback",()=>{
 const value=()=>({seasonId:sid,verified:true,penaltyStandings:build(sample())});
 for(const mutate of [v=>delete v.penaltyStandings,v=>v.seasonId="other",v=>v.penaltyStandings.rows.push(v.penaltyStandings.rows[0]),v=>v.penaltyStandings.rows[2].points=3,v=>v.penaltyStandings.rows.reverse(),v=>delete v.penaltyStandings.movement.a]){
  const v=value();mutate(v);assert.throws(()=>parse(v,sid));
 }
});
test("tabellino incompatibile blocca l'intera proiezione",()=>{const s=sample();s.reports[1].data.data.walkoverWinnerTeamId="b";assert.throws(()=>build(s));});
