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

const {standingsThroughMatchweek:through,fetchOfficialPenaltyStandings:fetchRows}=await import("../src/services/standings/OfficialPenaltyStandingsClient.ts");
test("storico: iniziale manuale, automatico solo dalla sua gara",()=>{
 const s=sample(), result=build(s,true);
 assert.deepEqual(result.history.map(h=>[h.matchweek,h.completed,h.rows.find(r=>r.teamId==="b").points]),[[0,false,-2],[1,true,1],[2,true,-2]]);
 assert.deepEqual(through(result.history,99),result.rows);
 assert.deepEqual(parse({seasonId:sid,verified:true,penaltyStandings:result},sid,true),result);
});
test("recupero ancora pendente cambia la soglia anche nelle istantanee",()=>{
 const s=sample();s.matches[0].data.status="postponed";s.reports.shift();
 const result=build(s,true);assert.equal(result.history[1].completed,false);
 assert.equal(through(result.history,2).find(r=>r.teamId==="b").penaltyPoints,2);
});
test("ritiro e tavolino revocato: storico ricalcolato senza duplicazioni",()=>{
 let s=sample();s.matches[1].data.status="played";s.reports[1]=report("bc",0,6);
 assert.equal(through(build(s,true).history,2).find(r=>r.teamId==="b").penaltyPoints,2);
 s=sample();s.registrations.push(doc("b",{seasonId:sid,teamId:"b",state:"active",effectsApplied:true,policy:"void_all",activationCommitId:"commit"}));
 assert.ok(build(s,true).history.every(h=>h.rows.every(r=>r.teamId!=="b")));
});
test("nessun fallback se storico richiesto assente o incoerente",()=>{
 const make=()=>({seasonId:sid,verified:true,penaltyStandings:build(sample(),true)});
 for(const mutate of [v=>delete v.penaltyStandings.history,v=>v.penaltyStandings.history.reverse(),v=>v.penaltyStandings.history[1].rows.pop(),v=>v.penaltyStandings.history[1].rows[0].points++,
 v=>v.penaltyStandings.history[0].completed=true,v=>v.penaltyStandings.history[2].matchweek=999]){
  const v=make();mutate(v);assert.throws(()=>parse(v,sid,true));
 }
 assert.throws(()=>through([],1));assert.throws(()=>through(make().penaltyStandings.history,-1));
});
test("lettura fresca: zero policy esplicito, errori HTTP e risposta di altra stagione bloccanti",async()=>{
 const original=globalThis.fetch;
 try{
  globalThis.fetch=async(url,options)=>{assert.equal(url,"/api/public/seasons/"+sid+"/withdrawal-state");assert.equal(options.cache,"no-store");return Response.json({seasonId:sid,verified:true,penaltyStandings:null});};
  assert.equal(await fetchRows(sid),null);
  globalThis.fetch=async()=>Response.json({}, {status:503});await assert.rejects(fetchRows(sid));
  globalThis.fetch=async()=>Response.json({seasonId:"other",verified:true,penaltyStandings:null});await assert.rejects(fetchRows(sid));
  globalThis.fetch=async()=>Response.json({seasonId:sid,verified:true,penaltyStandings:build(sample(),true)});assert.equal((await fetchRows(sid)).rows[2].points,-2);
 }finally{globalThis.fetch=original;}
});
test("live non altera lo storico dei risultati conclusi",()=>{
 const s=sample();s.matches[2].data={...s.matches[2].data,date:"2026-10-15",matchweek:3,status:"live",published:true,homeScore:1,awayScore:0};
 const result=build(s,true);assert.equal(result.history[3].completed,false);assert.deepEqual(result.history[3].rows,result.history[2].rows);
});
