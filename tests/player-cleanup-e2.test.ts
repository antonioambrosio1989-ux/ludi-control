import { test } from "vitest";
import assert from "node:assert/strict";
import { buildPlayerCleanupAudit, E2_COLLECTIONS, type AuditInventory } from "../src/services/player/PlayerCleanupReadModel";
import { readPlayerCleanupInventory } from "../src/server/player/PlayerCleanupAuditServer";
import type { Firestore } from "firebase-admin/firestore";

function fixture(): AuditInventory {
  const x: AuditInventory = Object.fromEntries([...E2_COLLECTIONS,"reportVersions"].map(k=>[k,[]]));
  x.players.push({id:"p1",data:{firstName:"Mario",lastName:"Rossi",competitionId:"league-one"}});
  x.seasons.push({id:"s1",data:{status:"active",name:"2026/27"}},{id:"s0",data:{status:"completed",name:"2025/26"}});
  return x;
}
function addMatch(x: AuditInventory, matchId: string, seasonId="s1", phase="regularSeason", details: Record<string,unknown>={}, outer: Record<string,unknown>={}) {
  const final = phase==="finalStage";
  x[final?"finalStageMatches":"matches"].push({id:matchId,data:{seasonId,homeTeamId:"t1",awayTeamId:"t2",date:"2026-10-01"}});
  x[final?"finalStageMatchReports":"matchReports"].push({id:matchId,data:{matchId,seasonId,status:"published",data:{status:"played",homePresentPlayerIds:["p1"],...details},...outer}});
}
const entry = (x: AuditInventory)=>buildPlayerCleanupAudit(x,"league-one").entries[0];
test("zero presenze: candidato diagnostico, non autorizzato alla cancellazione",()=>{
  const x=fixture(), r=buildPlayerCleanupAudit(x,"league-one");
  assert.equal(r.entries[0].category,"candidate"); assert.equal(r.entries[0].canDelete,false);
  assert.equal(r.deletionAuthorized,false);
});
test("cinque presenze consentono analisi; sei proteggono",()=>{
  const x=fixture(); for(let n=0;n<5;n++) addMatch(x,"m"+n);
  assert.equal(entry(x).category,"candidate"); assert.equal(entry(x).knownAppearances,5);
  addMatch(x,"m5"); assert.equal(entry(x).category,"protected"); assert.equal(entry(x).knownAppearances,6);
});
test("somma tutte le stagioni",()=>{const x=fixture(); for(let i=0;i<6;i++)addMatch(x,"m"+i,i<3?"s0":"s1"); assert.equal(entry(x).knownAppearances,6);});
test("regular e final stage con stesso ID sono distinti",()=>{const x=fixture();addMatch(x,"m");addMatch(x,"m","s1","finalStage");assert.equal(entry(x).knownAppearances,2);});
test("duplicazione tabellino non raddoppia presenze",()=>{const x=fixture();addMatch(x,"m");x.matchReports.push({...x.matchReports[0],id:"duplicate"});assert.equal(entry(x).knownAppearances,1);assert.equal(entry(x).category,"review");});
test("tavolino e rinvio non sono presenze",()=>{const x=fixture();addMatch(x,"m","s1","regularSeason",{status:"walkover"});addMatch(x,"n","s1","regularSeason",{status:"postponed"});assert.equal(entry(x).knownAppearances,0);});
test("bozza con riferimento comporta verifica",()=>{const x=fixture();addMatch(x,"m","s1","regularSeason",{},{status:"draft"});assert.equal(entry(x).category,"review");assert.equal(entry(x).knownAppearances,0);});
test("MVP protetto anche con una sola presenza",()=>{const x=fixture();addMatch(x,"m","s1","regularSeason",{mvpPlayerId:"p1"});assert.ok(entry(x).reasons.includes("MVP_PARTITA"));});
test("dettagli gol assist cartellini voto senza doppio conteggio",()=>{const x=fixture();addMatch(x,"m","s1","regularSeason",{performances:{p1:{playerId:"p1",status:"rated",goals:1,assists:1,yellowCards:2,redCards:1,vote:7.5}},goals:[{scorerPlayerId:"p1",type:"action"},{scorerPlayerId:"p2",assistPlayerId:"p1",type:"action"}]});const e=entry(x);assert.equal(e.goalsFromReports,1);assert.equal(e.assistsFromReports,1);assert.equal(e.matches[0].yellowCards,2);assert.equal(e.matches[0].vote,7.5);});
test("rosa attiva anche in altra competizione",()=>{const x=fixture();x.seasons.push({id:"other",data:{status:"active",competitionId:"premier"}});x.seasonPlayers.push({id:"r",data:{playerId:"p1",seasonId:"other",teamId:"t",status:"active"}});assert.equal(entry(x).category,"protected");});
test("rosa storica conclusa o svincolata non è attiva",()=>{const x=fixture();x.seasonPlayers.push({id:"r",data:{playerId:"p1",seasonId:"s0",teamId:"t",status:"active"}},{id:"r2",data:{playerId:"p1",seasonId:"s1",teamId:"t",status:"inactive"}});assert.equal(entry(x).category,"candidate");});
test("rosa fasi finali aperte protetta",()=>{const x=fixture();x.finalStagePlayers.push({id:"r",data:{playerId:"p1",seasonId:"s1",teamId:"t"}});assert.ok(entry(x).reasons.includes("ROSA_FASI_FINALI"));});
test("Hall of Fame per ID protetta",()=>{const x=fixture();x.hallOfFame.push({id:"a",data:{playerId:"p1",winnerType:"player"}});assert.ok(entry(x).reasons.includes("HALL_OF_FAME"));});
test("premio storico solo per nome richiede verifica",()=>{const x=fixture();x.hallOfFame.push({id:"a",data:{winnerName:"Rossi Mario",winnerType:"player"}});assert.equal(entry(x).category,"review");});
test("Top Five e riconoscimenti matchweek protetti",()=>{const x=fixture();x.matchweekAwards.push({id:"a",data:{confirmedLineup:{defenderPlayerIds:["p1"]}}});assert.ok(entry(x).reasons.includes("PREMIO_MATCHWEEK"));});
test("storico con gol in top20 protetto",()=>{const x=fixture();x.historicalPlayerSeasonStats.push({id:"a",data:{playerId:"p1",competitionId:"league-one",seasonId:"s0",appearances:1,goals:1}});assert.ok(entry(x).reasons.includes("CLASSIFICA_STORICA_TOP20"));});
test("sovrapposizione storico e tabellini non sommata ciecamente",()=>{const x=fixture();for(let i=0;i<3;i++)addMatch(x,"m"+i);x.historicalPlayerSeasonStats.push({id:"a",data:{playerId:"p1",competitionId:"league-one",seasonId:"s1",appearances:4,goals:0}});const e=entry(x);assert.equal(e.knownAppearances,4);assert.equal(e.upperAppearances,7);assert.equal(e.category,"review");});
test("versione storica non corrente richiede verifica",()=>{const x=fixture();x.reportVersions.push({id:"matchReports/m/versions/v",data:{data:{mvpPlayerId:"p1"}}});assert.equal(entry(x).category,"review");});
test("riferimenti operativi e vincitori votazioni",()=>{const x=fixture();x.gamesVotingPolls.push({id:"g",data:{candidate:{playerId:"p1"}}});assert.equal(entry(x).category,"review");x.gamesVotingPolls[0].data.winners=[{playerId:"p1"}];assert.equal(entry(x).category,"protected");});
test("nessun match per sottostringa ID",()=>{const x=fixture();addMatch(x,"m","s1","regularSeason",{homePresentPlayerIds:["p10"]});assert.equal(entry(x).knownAppearances,0);});
test("inventario incompleto bloccato",()=>{const x=fixture();delete x.hallOfFame;assert.throws(()=>entry(x),/AUDIT_COLLECTION_MISSING/);});
test("lettore usa solo limit/select/get e rifiuta budget ecceduto",async()=>{
  const query={limit(){return this;},select(){return this;},async get(){return {size:2,docs:[{id:"a",ref:{path:"players/a"},data:()=>({})},{id:"b",ref:{path:"players/b"},data:()=>({})}]};}};
  const db={collection:()=>query,collectionGroup:()=>query} as unknown as Firestore;
  await assert.rejects(readPlayerCleanupInventory(db,["players"],1),/AUDIT_READ_BUDGET_EXCEEDED/);
  const r=await readPlayerCleanupInventory(db,["players"],10);
  assert.equal(r.documentsRead,4);assert.equal(r.inventory.players.length,2);assert.equal(r.inventory.reportVersions.length,0);
});
