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
const {buildWithdrawalPenaltyPreview:preview}=await import("../src/services/withdrawal/WithdrawalPenaltyPreview.ts");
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


const config={format:"single_round_robin",totalMatchweeks:3,firstReturnMatchweek:null};
function draft(s,id="b",week=1){
  s.registrations.push(doc(id,{seasonId:sid,teamId:id,state:"draft_pending_activation",effectsApplied:false,effectiveMatchweek:week}));
  return s;
}
test("ritiro con annullamento: punti netti, sanzioni ricalcolate, input immutato",()=>{
  const s=draft(sample()),original=JSON.stringify(s);
  const result=preview(s,"b",config,1);
  assert.deepEqual(result.before.map(r=>[r.teamId,r.points]),[["c",3],["a",0],["b",-2]]);
  assert.deepEqual(result.after.map(r=>[r.teamId,r.points]),[["a",0],["c",0]]);
  assert.deepEqual(result.removedTeamIds,["b"]);
  assert.equal(JSON.stringify(s),original);
});
test("ritiro di un avversario: la sanzione automatica cambia sul calendario effettivo",()=>{
  const s=draft(sample(),"a");
  s.matches[0].data.status="postponed";s.reports.shift();
  const result=preview(s,"a",config,1);
  assert.equal(result.before.find(r=>r.teamId==="b").penaltyPoints,2);
  assert.equal(result.after.find(r=>r.teamId==="b").penaltyPoints,5);
});
test("nessun registro: conserva anteprima precedente",()=>{
  const s=draft(sample());delete s.registry;assert.equal(preview(s,"b",config,1),null);
});
test("ritiro nel ritorno: nessun punto o sanzione anticipata",()=>{
  const s=draft(sample(),"b",4);
  s.season.format="double_round_robin";
  // Complete second round (including unscheduled games).
  for(const [id,h,a] of [["ba","b","a"],["cb","c","b"],["ca","c","a"]]){
    s.matches.push(match(id,h,a,"","postponed",false));
  }
  const result=preview(s,"b",{format:"double_round_robin",totalMatchweeks:6,firstReturnMatchweek:4},4);
  assert.deepEqual(result.before,result.after);assert.deepEqual(result.removedTeamIds,[]);
});
test("bozza discordante, formato diverso e dati incoerenti bloccano",()=>{
  for(const change of [s=>s.registrations[0].data.effectiveMatchweek=2,s=>s.season.format="double_round_robin",s=>s.entries[1].data.status="withdrawn",s=>s.reports[1].data.data.walkoverWinnerTeamId="b"]){
    const s=draft(sample());change(s);assert.throws(()=>preview(s,"b",config,1));
  }
});
const {buildUnifiedWithdrawalPreview:unified}=await import("../src/services/withdrawal/WithdrawalUnifiedPreview.ts");
test("riepilogo admin: variazione netta, saldo sanzioni e squadra esclusa",()=>{
  const s=draft(sample(),"a");
  s.matches[0].data.status="postponed";s.reports.shift();
  const penaltyPreview=preview(s,"a",config,1);
  const input={seasonId:sid,withdrawnTeamId:"a",config,effectiveMatchweek:1,teamIds:["a","b","c"],
    matches:s.matches.map(m=>({id:m.id,...m.data})),
    reports:s.reports.filter(r=>r.id!=="unrelated").map(r=>({...r.data,data:{...r.data.data,homePresentPlayerIds:[],awayPresentPlayerIds:[],performances:{}}})),
    players:[],disciplinaryRecords:[],disciplinarySuspensions:[],penaltyPreview};
  const result=unified(input);
  assert.deepEqual(result.netStandings,{removedTeamIds:["a"]});
  assert.equal(result.teamChanges.find(r=>r.teamId==="b").penaltyPointsDelta,3);
  assert.equal(result.teamChanges.find(r=>r.teamId==="b").pointsDelta,-3);
  assert.equal(result.safeToApply,false);
  assert.deepEqual(result.sporting.standingsAfter,penaltyPreview.after);
});
