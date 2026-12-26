import test from "node:test";
import assert from "node:assert/strict";
import {registerHooks} from "node:module";
import {createHash} from "node:crypto";
registerHooks({resolve(s,c,n){if(s.startsWith("@/src/"))return n(new URL("../"+s.slice(2)+".ts",import.meta.url).href,c);if(/IndividualDeletion(?:Tombstone|RegistryPlan|OperationalPlan|SportingReferences|VotingReferences)\.ts$/.test(c.parentURL??"")&&s.startsWith(".")&&!s.endsWith(".ts"))return n(s+".ts",c);return n(s,c);}});
const {planIndividualDeletionOperations:plan,M04D3_OPERATIONAL_COLLECTIONS:coverage}=await import("../src/services/player/IndividualDeletionOperationalPlan.ts");
const pid="player1",cid="championship";
const row=(id,data)=>({id,data});
const key=(sid)=>"sp_"+Buffer.from(JSON.stringify([sid,pid])).toString("base64url");
const ik=createHash("sha256").update(JSON.stringify([cid,"mario","rossi",1990])).digest("hex");
const stats={appearances:1,goals:2,assists:1,yellowCards:0,redCards:0};
function fixture(history=true,current=true) {
 const e={competitionId:cid,playerId:pid,currentSeasonId:"now",profile:{competitionId:cid,playerId:pid,name:"Mario Rossi"},complete:true,unresolvedReferences:[],seasons:[],memberships:[],recognitions:[]};
 const I={players:[row(pid,{competitionId:cid,firstName:"Mario",lastName:"Rossi",baseRating:76,photoUrl:"example",historicalImportSources:history?[{seasonId:"past",seasonName:"2025/26",fileName:"archive"}]:[]}),row("other",{competitionId:"other",firstName:"Mario",lastName:"Rossi"})],playerPrivateProfiles:[row(pid,{birthYear:1990,createdAt:123}),row("other",{birthYear:1990})],seasons:[],seasonPlayers:[],finalStagePlayers:[],historicalPlayerSeasonStats:[],seasonPlayerKeys:[],playerIdentityKeys:[row(ik,{competitionId:cid,playerId:pid,firstName:"Mario",lastName:"Rossi",birthYear:1990})],teamEntries:[],withdrawalRegistrations:[]};
 for(const [sid,active,participates] of [["now",true,current],["past",false,history]]) {
  I.seasons.push(row(sid,{competitionId:cid,status:active?"active":"completed",isCurrent:active}));
  e.seasons.push({competitionId:cid,seasonId:sid,seasonLabel:sid,state:active?"active":"completed",hasReferences:participates,teams:participates?[{teamId:"team",name:"Team"}]:[],stats:participates?stats:null});
  if(!participates)continue;
  const rid="roster-"+sid;
  I.seasonPlayers.push(row(rid,{seasonId:sid,playerId:pid,teamId:"team",role:"Attaccante",status:active?"inactive":"active"}));
  I.seasonPlayerKeys.push(row(key(sid),{seasonId:sid,playerId:pid,seasonPlayerId:rid}));
  I.teamEntries.push(row("seasons/"+sid+"/teamEntries/team",{seasonId:sid,teamId:"team",status:active?"active":"completed"}));
  e.memberships.push({competitionId:cid,seasonId:sid,playerId:pid,teamId:"team",teamName:"Team",phase:"regularSeason",rosterActive:false,teamActive:active});
  if(!active) I.historicalPlayerSeasonStats.push(row("history",{seasonId:sid,competitionId:cid,playerId:pid,teamName:"Team",...stats}));
 }
 return {e,I};
}
const doc=(path,data)=>({path,data});
function operational(sid="now"){
 const mid="fixture-"+sid;
 const side={teamId:"team",status:"published",playerIds:["teammate",pid,"third"],goalkeeperId:pid,guestPlayers:[{id:"guest-id",name:"Guest"}],pendingGoalkeeper:false,pendingLineupEdit:null,pendingPlayerConfirmation:null};
 const docs=[
  doc("matches/"+mid,{seasonId:sid,status:"played",homeTeamId:"team",awayTeamId:"away"}),
  doc("matchReports/"+mid,{matchId:mid,seasonId:sid,status:"published",data:{matchId:mid,status:"played",homePresentPlayerIds:["teammate"],awayPresentPlayerIds:["opponent"]}}),
  doc("lineupRequests/"+mid+"__team",{...structuredClone(side),matchId:mid,seasonId:sid,side:"home",rawResponse:"Mario Rossi"}),
  doc("matchLineups/"+mid,{matchId:mid,seasonId:sid,home:structuredClone(side),away:{teamId:"away",status:"published",playerIds:["opponent"]}}),
  doc("lineupAdminEdits/edit-"+sid,{matchId:mid,seasonId:sid,teamId:"team",side:"home",adminUid:"admin",source:"ludi-control",createdAt:123,previousPlayerIds:[pid,"teammate"],nextPlayerIds:["teammate"],previousGoalkeeperId:pid,nextGoalkeeperId:null}),
  doc("lineupRosterSuggestions/"+mid+"__team__guest1",{matchId:mid,seasonId:sid,teamId:"team",side:"home",requestId:mid+"__team",guestPlayerId:"guest1",name:"Mario Rossi",playerId:pid,seasonPlayerId:"roster-"+sid,status:"pending"})
 ];
 return {documents:docs,coveredCollections:[...coverage],completeWithinKnownCollections:true,unresolved:[]};
}
const run=(f,o,mode="season")=>plan(f.e,mode,f.I,o);
const assertReview=(f,o)=>{const r=run(f,o);assert.equal(r.status,"REVIEW",JSON.stringify(r));assert.deepEqual(r.changes,[]);return r;};
const at=(s,p)=>s.documents.find(r=>r.path===p).data;
test("B1 convocazioni chiuse, audit e suggerimenti: conserva nome, ordine e before-image senza creare presenze",()=>{
 const f=fixture(false),o=operational(),before=JSON.stringify(o),r=run(f,o);
 assert.equal(r.status,"PARTIAL_PLAN",JSON.stringify(r.review));assert.equal(r.changes.length,4);assert.equal(r.deletionAuthorized,false);
 const req=r.changes.find(c=>c.path.startsWith("lineupRequests/")).after;
 assert.deepEqual(req.playerIds,["teammate","third"]);assert.equal(req.goalkeeperId,null);
 assert.equal(req.cleanupArchivedCallups[0].name,"Mario Rossi");assert.equal(req.cleanupArchivedCallups[0].positionAtArchive,1);
 assert.equal(req.rawResponse,"Mario Rossi");assert.deepEqual(req.guestPlayers,[{id:"guest-id",name:"Guest"}]);
 const edit=r.changes.find(c=>c.path.startsWith("lineupAdminEdits/")).after;
 assert.match(edit.previousPlayerIds[0],/^archived-lineup-audit-/);assert.equal(edit.createdAt,123);
 const sug=r.changes.find(c=>c.path.startsWith("lineupRosterSuggestions/")).after;
 assert.equal(sug.status,"cancelled");assert.equal(sug.cleanupArchivedSuggestion.previousStatus,"pending");
 assert.equal(sug.playerId,undefined);assert.equal(sug.seasonPlayerId,undefined);
 assert.ok(r.changes.every(c=>!c.path.startsWith("matchReports/")));assert.equal(JSON.stringify(o),before);
});
test("B2 non cambia convocazioni storiche e B3 le proietta",()=>{
 const f=fixture(),o=operational("past"),r=run(f,o);
 assert.equal(r.status,"PARTIAL_PLAN");assert.equal(r.changes.length,0);assert.ok(r.entries.every(e=>e.action==="PRESERVE_HISTORY"));
 const b=run(fixture(true,false),o,"definitive");assert.equal(b.status,"PARTIAL_PLAN",JSON.stringify(b.review));assert.equal(b.changes.length,4);
});
test("tabellino reale resta delegato a D1, nessuna nuova presenza",()=>{
 const o=operational();at(o,"matchReports/fixture-now").data.homePresentPlayerIds.push(pid);
 const r=run(fixture(false),o);assert.equal(r.status,"PARTIAL_PLAN");
 assert.ok(r.entries.some(e=>e.action==="DEFER_REPORT_D1"));assert.equal(r.changes.length,4);
});
test("gara aperta, in diretta, rinviata e mancata pubblicazione non producono modifiche",()=>{
 for(const status of ["scheduled","live","postponed"]){const o=operational();at(o,"matches/fixture-now").status=status;assertReview(fixture(false),o);}
 const o=operational();at(o,"matchReports/fixture-now").status="draft";assertReview(fixture(false),o);
});
test("formazione pendente, portiere discordante e presenza nella squadra avversaria richiedono revisione",()=>{
 for(const update of [{pendingLineupEdit:{action:"add"}},{pendingGoalkeeper:true},{goalkeeper:{kind:"roster",playerId:"third"}},{unresolvedLabels:["x"]}]){
  const o=operational();Object.assign(at(o,"lineupRequests/fixture-now__team"),update);assertReview(fixture(false),o);
 }
 const o=operational();at(o,"matchReports/fixture-now").data.awayPresentPlayerIds.push(pid);assertReview(fixture(false),o);
});
test("audit registrazione ospite conserva identita storica e verifica la rosa esatta",()=>{
 const o=operational();const d=at(o,"lineupAdminEdits/edit-now");
 Object.assign(d,{action:"register_lineup_guest",guestId:"guestOriginal",guestName:"Mario Rossi",playerId:pid,seasonPlayerId:"roster-now"});
 for(const k of ["previousPlayerIds","nextPlayerIds","previousGoalkeeperId","nextGoalkeeperId"])delete d[k];
 assert.equal(run(fixture(false),o).status,"PARTIAL_PLAN");
 d.seasonPlayerId="unrelated";assertReview(fixture(false),o);
});
test("suggerimento con alias di iscrizione corrente ma giocatore diverso non viene alterato",()=>{
 const o=operational();at(o,"lineupRosterSuggestions/fixture-now__team__guest1").playerId="other";assertReview(fixture(false),o);
});
test("riferimenti ignoti, ID nascosto in chiave/valore, altra competizione e alias corrente nello storico",()=>{
 for(const data of [{seasonId:"now",map:{[pid]:true}},{seasonId:"now",key:"prefix-"+pid},{seasonId:"now",playerId:pid,competitionId:"other"}]){
  const o=operational();o.documents.push(doc("arbitraryCollection/arbitrary",data));assertReview(fixture(),o);
 }
 const o=operational("past");o.documents.push(doc("arbitraryCollection/arbitrary",{seasonId:"past",key:"roster-now"}));assertReview(fixture(),o);
});
test("disciplina, trasferimenti, fantasy, votazioni e comunicati non modificati",()=>{
 for(const root of ["disciplinaryRecords","disciplinarySuspensions","seasonTransfers","gamesVotingPolls","fantasyPlayers","officialCommunications"]){
  const o=operational();o.documents.push(doc(root+"/ref",{seasonId:"now",playerId:pid,status:"active"}));assertReview(fixture(false),o);
 }
});
test("archivi preesistenti immutati; tombstone richiede riconciliazione",()=>{
 const o=operational();o.documents.push(doc("playerCleanupFinalAudits/batch/backups/entry",{before:{playerId:pid}}));
 let r=run(fixture(false),o);assert.equal(r.status,"PARTIAL_PLAN");assert.ok(r.entries.some(e=>e.action==="PRESERVE_ARCHIVE"));
 o.documents.push(doc("playerMergeTombstones/"+pid,{playerId:pid}));assertReview(fixture(false),o);
});
test("inventario parziale, duplicati e valori non scansionabili non autorizzano",()=>{
 const f=fixture(false);
 for(const modify of [o=>o.coveredCollections.pop(),o=>o.unresolved.push("unknown"),o=>o.documents.push(o.documents[0]),o=>o.documents.push(doc("other/data",{field:new Date()}))]){const o=operational();modify(o);assertReview(f,o);}
});
test("nessun limite numerico alle presenze, politica A e premi sempre protetti",()=>{
 const f=fixture(false);f.e.seasons[0].stats.appearances=30;
 assert.equal(run(f,operational()).status,"PARTIAL_PLAN");
 f.e.memberships[0].rosterActive=true;assert.equal(run(f,operational()).status,"BLOCKED");
 const g=fixture(false);g.e.recognitions.push({competitionId:cid,playerId:pid,seasonId:"now",seasonLabel:"2026/27",label:"Miglior portiere",source:"seasonal",status:"confirmed"});
 assert.equal(run(g,operational()).status,"BLOCKED");
});
