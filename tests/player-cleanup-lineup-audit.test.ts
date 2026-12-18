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

const requestPath="lineupRequests/"+mid+"__home",lineupPath="matchLineups/"+mid;
function closedCallups(){
 const rows=fixture();
 const side={teamId:"home",status:"published",playerIds:[other,player,"registered"],guestPlayers:[{id:"guest-id",name:"Ospite Esistente"}],
  goalkeeperId:player,pendingGoalkeeper:false};
 rows.push({path:requestPath,data:{...structuredClone(side),matchId:mid,seasonId:sid,side:"home",pendingPlayerConfirmation:null,pendingLineupEdit:null,unresolvedLabels:[],recognizedLabels:["Mario Convocato"],rawResponse:"Mario Convocato"}},
 {path:lineupPath,data:{matchId:mid,seasonId:sid,home:structuredClone(side),away:{teamId:"away",status:"published",playerIds:["away-player"],goalkeeperId:"away-player"}}});
 return rows;
}
const rowData=(rows:CleanupDocument[],path:string)=>rows.find(r=>r.path===path)!.data;
test("caso reale riprodotto: convocato portiere mai sceso in campo, richiesta e formazione pubblicate",()=>{
 const rows=closedCallups(),original=structuredClone(rows),p=plan(rows);
 assert.equal(p.appearances,0);assert.equal(p.convertedReports,0);
 assert.equal(p.changes.some(c=>c.path.startsWith("matchReports/")),false);
 for(const path of [requestPath,lineupPath]){
  const c=p.changes.find(r=>r.path===path)!;assert.ok(c.after);
  const a=(path===lineupPath?c.after.home:c.after) as Record<string,unknown>;
  assert.deepEqual(a.playerIds,[other,"registered"]);assert.equal(a.goalkeeperId,null);
  assert.deepEqual(a.guestPlayers,[{id:"guest-id",name:"Ospite Esistente"}]);
  const refs=a.cleanupArchivedCallups as Record<string,unknown>[];
  assert.equal(refs.length,1);assert.equal(refs[0].name,"Mario Convocato");assert.equal(refs[0].wasGoalkeeper,true);
  assert.equal(refs[0].positionAtArchive,1);assert.ok(p.temporaryIds.includes(refs[0].ref as string));
  assert.equal(a.status,"published");assert.equal(JSON.stringify(c.after).includes(player),false);
  if(path===lineupPath)assert.deepEqual(c.after.away,rowData(original,path).away);
  else assert.equal(c.after.rawResponse,"Mario Convocato");
 }
 assert.deepEqual(rows,original);
});
test("formazione storica con portiere legacy: mantiene gli altri ospiti, rimuove puntatore",()=>{
 const rows=closedCallups();
 for(const v of [rowData(rows,requestPath),rowData(rows,lineupPath).home as Record<string,unknown>]){
  delete v.goalkeeperId;v.goalkeeper={kind:"roster",playerId:player,name:"Mario Convocato"};
 }
 const p=plan(rows);
 assert.equal(p.changes.find(c=>c.path===requestPath)!.after!.goalkeeper,null);
 assert.equal((p.changes.find(c=>c.path===lineupPath)!.after!.home as Record<string,unknown>).goalkeeper,null);
});
test("convocazioni non concluse, pendenti, con portiere discordante o riferimenti ignoti bloccano",()=>{
 for(const patch of [{status:"needs_review"},{pendingLineupEdit:{action:"add"}},{pendingPlayerConfirmation:{name:"pending"}},{pendingGoalkeeper:true},{pendingGoalkeeperName:"pending"},{unresolvedLabels:["unknown"]}]){
  const rows=closedCallups();Object.assign(rowData(rows,requestPath),patch);assert.throws(()=>plan(rows),/E4_LINEUP_HISTORY_PENDING/);
 }
 const conflict=closedCallups();rowData(conflict,requestPath).goalkeeper={kind:"roster",playerId:other};assert.throws(()=>plan(conflict),/E4_LINEUP_HISTORY_KEEPER/);
 const unknown=closedCallups();rowData(unknown,requestPath).unexpected={playerId:player};assert.throws(()=>plan(unknown),/E4_UNSUPPORTED_REFERENCE/);
 const wrong=closedCallups();rowData(wrong,requestPath).teamId="away";assert.throws(()=>plan(wrong),/E4_LINEUP_HISTORY_CONTEXT/);
 const future=closedCallups().filter(r=>r.path!==editPath);rowData(future,"matches/"+mid).status="scheduled";assert.throws(()=>plan(future),/E4_LINEUP_HISTORY_OPEN/);
});
test("selezione multipla nella stessa convocazione storica conserva i nomi e non altera il tabellino",()=>{
 const rows=closedCallups(),p=planPlayerCleanupBatch(rows,competition,[player,other]);
 const req=p.changes.find(c=>c.path===requestPath)!.after!;
 assert.deepEqual(req.playerIds,["registered"]);assert.equal(req.goalkeeperId,null);
 assert.equal((req.cleanupArchivedCallups as unknown[]).length,2);
 assert.equal(p.temporaryIds.length,6);assert.equal(p.appearances.every(x=>x.count===0),true);
 assert.equal(p.changes.some(c=>c.path.startsWith("matchReports/")),false);
});
test("quattro documenti come audit reale, registrazione pregressa e convocazione portiere senza presenze",()=>{
 const rows=closedCallups(),member="historical-roster-example";
 Object.assign(edit(rows),{previousPlayerIds:[other,player,"registered"],nextPlayerIds:[other,player,"registered"],nextGoalkeeperId:player});
 rows.push({path:"seasonPlayers/"+member,data:{seasonId:sid,teamId:"home",playerId:player,role:"Portiere",status:"inactive"}},
 {path:"lineupAdminEdits/registration",data:{matchId:mid,seasonId:sid,teamId:"home",side:"home",adminUid:"admin-fixture",source:"ludi-control",createdAt:123,
  action:"register_lineup_guest",guestId:"guest-original",guestName:"Mario Convocato",playerId:player,seasonPlayerId:member}});
 const p=plan(rows);
 assert.equal(p.appearances,0);assert.equal(p.convertedReports,0);
 assert.equal(p.temporaryIds.length,4);
 for(const path of [requestPath,lineupPath,editPath,"lineupAdminEdits/registration"]){
  const c=p.changes.find(r=>r.path===path)!;assert.ok(c.after);
  assert.equal(JSON.stringify(c.after).includes(player),false);
  assert.equal(JSON.stringify(c.after).includes(member),false);
 }
 assert.equal(p.changes.find(c=>c.path==="seasonPlayers/"+member)!.after,null);
 assert.equal(p.changes.some(c=>c.path.startsWith("matchReports/")),false);
});

// Real incident shape, synthetic identities: official report proves legacy keeper,
// whereas newer designated keeper is absent. Both representations must agree after
// archiving, while the match report and all other player data stay unchanged.
function discordantCallup(){
 const rows=closedCallups(),keeper="registered";
 const report=rowData(rows,"matchReports/"+mid).data as Record<string,unknown>;
 report.performances={[keeper]:{playerId:keeper,teamId:"home",status:"rated",goalsConceded:10},
  "away-keeper":{playerId:"away-keeper",teamId:"away",status:"rated",goalsConceded:12}};
 report.awayPresentPlayerIds=["away-keeper"];
 for(const v of [rowData(rows,requestPath),rowData(rows,lineupPath).home as Record<string,unknown>]){
  v.goalkeeper={kind:"roster",playerId:keeper,name:"Portiere Effettivo"};
 }
 return rows;
}
test("portiere convocato ma assente: conserva e riallinea il portiere verificato dal tabellino",()=>{
 const rows=discordantCallup(),original=structuredClone(rows),p=plan(rows);
 assert.equal(p.appearances,0);assert.equal(p.convertedReports,0);
 assert.equal(p.changes.some(c=>c.path.startsWith("matchReports/")),false);
 for(const path of [requestPath,lineupPath]){
  const c=p.changes.find(r=>r.path===path)!,after=(path===lineupPath?c.after!.home:c.after) as Record<string,unknown>;
  assert.deepEqual(after.playerIds,[other,"registered"]);
  assert.equal(after.goalkeeperId,"registered");
  assert.deepEqual(after.goalkeeper,{kind:"roster",playerId:"registered",name:"Portiere Effettivo"});
  const archived=(after.cleanupArchivedCallups as Record<string,unknown>[])[0];
  assert.equal(archived.wasGoalkeeper,true);assert.equal(archived.keeperResolution,"published-report");
  assert.equal(archived.name,"Mario Convocato");
  assert.equal(JSON.stringify(c.after).includes(player),false);
 }
 assert.deepEqual(rows,original);
});
test("discordanza non risolvibile senza conferma univoca nel tabellino",()=>{
 for(const patch of [
  {teamId:"away"},{playerId:"different"},{goalsConceded:null},{goalsConceded:-1},{goalsConceded:1.5},
  {role:"Difensore"}
 ]){
  const rows=discordantCallup(),d=rowData(rows,"matchReports/"+mid).data as Record<string,unknown>;
  Object.assign((d.performances as Record<string,Record<string,unknown>>).registered,patch);
  assert.throws(()=>plan(rows),/E4_LINEUP_HISTORY_KEEPER/);
 }
 const absent=discordantCallup();(rowData(absent,"matchReports/"+mid).data as Record<string,unknown>).homePresentPlayerIds=[];
 assert.throws(()=>plan(absent),/E4_LINEUP_HISTORY_KEEPER/);
 const notCalled=discordantCallup();rowData(notCalled,requestPath).playerIds=[other,player];
 assert.throws(()=>plan(notCalled),/E4_LINEUP_HISTORY_KEEPER/);
 const multiple=discordantCallup(),d=rowData(multiple,"matchReports/"+mid).data as Record<string,unknown>;
 (d.performances as Record<string,unknown>)[other]={teamId:"home",role:"Portiere",goalsConceded:3};
 assert.throws(()=>plan(multiple),/E4_LINEUP_HISTORY_KEEPER/);
 const guest=discordantCallup();rowData(guest,requestPath).goalkeeper={kind:"guest",guestPlayerId:"registered",name:"Guest"};
 assert.throws(()=>plan(guest),/E4_LINEUP_HISTORY_KEEPER/);
});
test("discordanza se il convocato ha giocato: non sostituisce il suo ruolo sulla base del solo altro portiere",()=>{
 const rows=discordantCallup(),d=rowData(rows,"matchReports/"+mid).data as Record<string,unknown>;
 d.homePresentPlayerIds=["registered",player];
 (d.performances as Record<string,unknown>)[player]={playerId:player,teamId:"home",status:"rated",role:"Difensore",yellowCards:0,redCards:0};
 assert.throws(()=>plan(rows),/E4_LINEUP_HISTORY_KEEPER/);
});

function rosterSuggestion(status:string){
 const rows=fixture(),requestId=mid+"__home",guestId="guest-synthetic-1",path="lineupRosterSuggestions/"+requestId+"__"+guestId;
 rows.push({path,data:{matchId:mid,seasonId:sid,teamId:"home",teamName:"Home",side:"home",requestId,guestPlayerId:guestId,name:"Convocato",playerId:player,status,createdAt:123}});
 return {rows,path};
}
test("suggerimento rosa approvato: conserva stato e storico, non trattiene il profilo",()=>{
 const {rows,path}=rosterSuggestion("approved"),original=structuredClone(rows),p=plan(rows);
 const c=p.changes.find(x=>x.path===path)!;assert.ok(c.after);
 assert.equal(c.after.status,"approved");assert.equal(c.after.playerId,undefined);assert.equal(c.after.name,"Convocato");
 const a=c.after.cleanupArchivedSuggestion as Record<string,unknown>;
 assert.equal(a.previousStatus,"approved");assert.equal(a.name,"Mario Convocato");assert.ok(p.temporaryIds.includes(a.ref as string));
 assert.deepEqual(rows,original);assert.equal(p.convertedReports,0);
});
test("suggerimento non ancora gestito: chiude la proposta senza creare o riattivare profili",()=>{
 const {rows,path}=rosterSuggestion("pending"),p=plan(rows),c=p.changes.find(x=>x.path===path)!;
 assert.equal(c.after!.status,"cancelled");assert.equal(c.after!.playerId,undefined);
 assert.equal((c.after!.cleanupArchivedSuggestion as Record<string,unknown>).previousStatus,"pending");
});
test("suggerimento futuro pendente isolato non blocca; un riferimento a convocazione futura invece blocca",()=>{
 const {rows,path}=rosterSuggestion("pending");
 // Isolate this suggestion from the historical admin edit fixture.
 const isolated=rows.filter(r=>r.path!==editPath);rowData(isolated,"matches/"+mid).status="scheduled";
 assert.equal(plan(isolated).changes.find(x=>x.path===path)!.after!.status,"cancelled");
 isolated.push({path:requestPath,data:{matchId:mid,seasonId:sid,teamId:"home",side:"home",status:"published",playerIds:[player]}});
 assert.throws(()=>plan(isolated),/E4_LINEUP_HISTORY_OPEN/);
});
test("suggerimento: schema o contesto sconosciuto e altri riferimenti restano bloccati",()=>{
 for(const patch of [{status:"unknown"},{teamId:"away"},{unexpected:{playerId:player}},{seasonPlayerId:"another-membership"}]){
  const {rows,path}=rosterSuggestion("approved");Object.assign(rowData(rows,path),patch);
  assert.throws(()=>plan(rows),/E4_UNSUPPORTED_REFERENCE/);
 }
});
