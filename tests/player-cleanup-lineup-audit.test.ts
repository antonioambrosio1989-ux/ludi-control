import {test} from "vitest";
import assert from "node:assert/strict";
import {planPlayerCleanupArchive,type CleanupDocument} from "../src/services/player/PlayerCleanupArchivePlan";
import {planPlayerCleanupBatch} from "../src/services/player/PlayerCleanupBatchPlan";
import {buildPlayerCleanupAudit,E2_COLLECTIONS,type AuditInventory} from "../src/services/player/PlayerCleanupReadModel";

const player="cleanup-e4-fixture-zero",other="cleanup-e4-fixture-other",competition="league-one",sid="synthetic-season",mid="synthetic-match",editPath="lineupAdminEdits/audit-1";
function fixture():CleanupDocument[]{
 return [
  {path:"players/"+player,data:{firstName:"Mario",lastName:"Convocato",competitionId:competition}},
  {path:"players/"+other,data:{firstName:"Luca",lastName:"Convocato",competitionId:competition}},
  {path:"seasons/"+sid,data:{status:"active",competitionId:competition}},
  {path:"matches/"+mid,data:{seasonId:sid,status:"played",homeTeamId:"home",awayTeamId:"away"}},
  {path:"matchReports/"+mid,data:{matchId:mid,seasonId:sid,status:"published",data:{
    matchId:mid,status:"played",homePresentPlayerIds:["registered"],awayPresentPlayerIds:[],
    performances:{},goals:[],mvpPlayerId:"registered"}}},
  {path:editPath,data:{matchId:mid,seasonId:sid,teamId:"home",side:"home",adminUid:"admin-fixture",source:"ludi-control",createdAt:123,
    previousPlayerIds:[player,other,"registered"],nextPlayerIds:[other,"registered"],previousGoalkeeperId:player,nextGoalkeeperId:null}},
 ];
}
const plan=(rows:CleanupDocument[])=>planPlayerCleanupArchive(rows,competition,player);
function edit(rows:CleanupDocument[]){return rows.find(r=>r.path===editPath)!.data;}
test("convocazione storica senza presenze: non blocca, conserva nome e altre identita",()=>{
 const rows=fixture(),original=structuredClone(rows),p=plan(rows);
 assert.equal(p.appearances,0);assert.equal(p.convertedReports,0);
 const c=p.changes.find(r=>r.path===editPath)!;assert.ok(c.after);assert.deepEqual(c.before,edit(original));
 const token=p.temporaryIds[0];assert.match(token,/^archived-lineup-audit-[a-f0-9]{64}$/);
 assert.deepEqual(c.after.previousPlayerIds,[token,other,"registered"]);
 assert.deepEqual(c.after.nextPlayerIds,[other,"registered"]);
 assert.equal(c.after.previousGoalkeeperId,token);assert.equal(c.after.nextGoalkeeperId,null);
 assert.deepEqual(c.after.cleanupArchivedLineupRefs,[{kind:"cleanup-lineup-audit-v1",ref:token,name:"Mario Convocato"}]);
 assert.equal(c.after.adminUid,"admin-fixture");assert.equal(c.after.createdAt,123);
 assert.deepEqual(rows,original);assert.equal(p.deletionAuthorized,false);
});
test("approvazione ospite associata al profilo: conserva registro interno",()=>{
 const rows=fixture(),d=edit(rows);
 for(const k of ["previousPlayerIds","nextPlayerIds","previousGoalkeeperId","nextGoalkeeperId"])delete d[k];
 Object.assign(d,{action:"approve_lineup_guest",guestId:"guest-fixture",guestName:"Convocato Mario",playerId:player,identityResolution:"new"});
 const p=plan(rows),after=p.changes.find(r=>r.path===editPath)!.after!;
 assert.equal(after.playerId,p.temporaryIds[0]);assert.equal(after.guestId,"guest-fixture");assert.equal(after.guestName,"Convocato Mario");
 assert.equal(p.appearances,0);
});
test("registrazione ospite con iscrizione inattiva: aggiorna anche identificativo storico della rosa",()=>{
 const rows=fixture(),d=edit(rows),member="synthetic-inactive-roster";
 for(const k of ["previousPlayerIds","nextPlayerIds","previousGoalkeeperId","nextGoalkeeperId"])delete d[k];
 Object.assign(d,{action:"register_lineup_guest",guestId:"guest-fixture",guestName:"Convocato Mario",playerId:player,seasonPlayerId:member,identityResolution:"existing"});
 rows.push({path:"seasonPlayers/"+member,data:{seasonId:sid,teamId:"home",playerId:player,role:"Difensore",status:"inactive"}});
 const p=plan(rows),after=p.changes.find(r=>r.path===editPath)!.after!;
 assert.equal(after.playerId,p.temporaryIds[0]);assert.equal(after.seasonPlayerId,p.temporaryIds[0]+"-membership");
 assert.ok(p.changes.some(c=>c.path==="seasonPlayers/"+member&&c.after===null));
});
test("due convocati nello stesso audit: piano composto e nome per ciascuno, terzi intatti",()=>{
 const rows=fixture(),p=planPlayerCleanupBatch(rows,competition,[other,player]);
 assert.equal(p.appearances.every(x=>x.count===0),true);
 const c=p.changes.find(r=>r.path===editPath)!;
 assert.equal((c.after!.cleanupArchivedLineupRefs as unknown[]).length,2);
 assert.equal((c.after!.previousPlayerIds as string[])[2],"registered");
 assert.equal((c.after!.nextPlayerIds as string[])[1],"registered");
 assert.equal(c.before,edit(rows));assert.equal(p.temporaryIds.length,2);
});
test("partita futura/live/rinviata e tabellino assente non autorizzano una pulizia",()=>{
 for(const status of ["scheduled","live","postponed"]){
  const rows=fixture();rows.find(r=>r.path==="matches/"+mid)!.data.status=status;
  assert.throws(()=>plan(rows),/E4_LINEUP_AUDIT_MATCH_OPEN/);
 }
 assert.throws(()=>plan(fixture().filter(r=>r.path!=="matchReports/"+mid)),/E4_LINEUP_AUDIT_REPORT_UNVERIFIED/);
});
test("riferimenti operativi, rosa attiva, altri campi sconosciuti e azioni non riconosciute restano bloccati",()=>{
 for(const collection of ["matchLineups","lineupRequests","lineupRosterSuggestions","otherCollection"]){
  const rows=fixture();rows.push({path:collection+"/x",data:{playerIds:[player]}});
  assert.throws(()=>plan(rows),/E4_UNSUPPORTED_REFERENCE/);
 }
 const rows=fixture();rows.push({path:"seasonPlayers/active",data:{playerId:player,seasonId:sid,teamId:"home",role:"Difensore",status:"active"}});
 assert.throws(()=>plan(rows),/E4_NOT_ELIGIBLE/);
 const unknown=fixture();edit(unknown).unexpected={playerId:player};
 assert.throws(()=>plan(unknown),/E4_UNSUPPORTED_REFERENCE/);
 const wrong=fixture();edit(wrong).action="unknown_action";
 assert.throws(()=>plan(wrong),/E4_UNSUPPORTED_REFERENCE/);
 const mismatch=fixture();edit(mismatch).teamId="elsewhere";
 assert.throws(()=>plan(mismatch),/E4_LINEUP_AUDIT_MATCH_UNVERIFIED/);
});
test("ispezione mostra il riferimento storico senza convertirlo in presenza",()=>{
 const rows=fixture(),inventory:AuditInventory=Object.fromEntries([...E2_COLLECTIONS,"reportVersions"].map(k=>[k,[]]));
 for(const r of rows){const [collection,id]=r.path.split("/");inventory[collection]?.push({id,data:r.data});}
 const result=buildPlayerCleanupAudit(inventory,competition).entries.find(e=>e.playerId===player)!;
 assert.equal(result.knownAppearances,0);assert.equal(result.category,"candidate");
 assert.equal(result.referenceCounts.lineupAdminEdits,1);
});
