import test,{after} from "node:test";
import assert from "node:assert/strict";
import {registerHooks} from "node:module";
import {createHash,randomUUID} from "node:crypto";
import {initializeApp,deleteApp} from "firebase-admin/app";
import {getFirestore,FieldValue} from "firebase-admin/firestore";
registerHooks({resolve(s,c,n){if(s.startsWith("@/src/"))return n(new URL("../"+s.slice(2)+".ts",import.meta.url).href,c);if(c.parentURL?.endsWith("/IndividualDeletionCooperativeFence.ts")&&s==="./PlayerWriteCoordination")return n(s+".ts",c);if(/IndividualDeletion(?:Tombstone|SeasonWriteGuard|RegistryPlan|OperationalPlan|SportingReferences|VotingReferences|UnifiedPlan|Projection|ArchiveProtocol|FirestoreCodec|InventoryReader|LegacyLedger|PublicEpoch|AtomicPlan|EmulatorGrpcReader|EmulatorAtomicWriter|EmulatorFence)\.ts$/.test(c.parentURL??"")&&s.startsWith(".")&&!s.endsWith(".ts"))return n(s+".ts",c);return n(s,c);}});
const {planIndividualDeletionUnified:plan,M04D4_REQUIRED_COLLECTIONS:coverage}=await import("../src/services/player/IndividualDeletionUnifiedPlan.ts");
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



function report(o,sid="now"){
 const mid="fixture-"+sid,p="matchReports/"+mid,r=at(o,p);
 Object.assign(at(o,"matches/"+mid),{date:"2026-10-12",published:true});
 r.version=1;
 Object.assign(r.data,{homeScore:2,awayScore:1,homePresentPlayerIds:["teammate",pid],awayPresentPlayerIds:["opponent"],
  performances:{[pid]:{playerId:pid,teamId:"team",role:"Attaccante",status:"rated",vote:7.5,goals:1,assists:1,yellowCards:1,redCards:0},teammate:{playerId:"teammate",goals:1}},
  goals:[{scorerPlayerId:pid,assistPlayerId:"teammate"},{scorerPlayerId:"teammate",assistPlayerId:pid}]});
 o.documents.push(doc(p+"/versions/1",{matchId:mid,seasonId:sid,version:1,data:structuredClone(r.data),publishedAt:123,publishedBy:"admin"}));
 return r;
}


const {prepareIndividualAtomicDeletionLocal:prepare,proposeIndividualAtomicDeletionLocal:commit,prepareIndividualAtomicRestoreLocal:prepareRestore,proposeIndividualAtomicRestoreLocal:restore,M04E3A_ARCHIVE_COLLECTION:archiveRoot}=await import("../src/services/player/IndividualDeletionAtomicPlan.ts");
const {encodeIndividualFirestoreFields:encode,decodeIndividualFirestoreDocument:decode,fingerprintIndividualFirestoreInventory:fp,M04E2A_NATIVE_TAG:tag}=await import("../src/services/player/IndividualDeletionFirestoreCodec.ts");

const {createIndividualEmulatorGrpcReader:createReader}=await import("../src/services/player/IndividualDeletionEmulatorGrpcReader.ts");
const {readIndividualFirestoreInventory:read}=await import("../src/services/player/IndividualDeletionInventoryReader.ts");
const {createIndividualEmulatorAtomicWriter:createWriter,assertIndividualAtomicEmulatorIsolation:guard}=await import("../src/services/player/IndividualDeletionEmulatorAtomicWriter.ts");
guard();const writer=createWriter(),reader=createReader(2);
after(()=>{writer.close();reader.close()});
const project=reader.scope.projectId,db="projects/"+project+"/databases/(default)",prefix=db+"/documents/",base="http://127.0.0.1:18780/v1/"+prefix;
const actor="admin-a",now=1000000;
const confirm=(t,word="ELIMINA",time=now+1000,uid=actor)=>({actorId:uid,confirmation:word,digest:t.digest,nowMs:time});

const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function seed(path,data){
 guard();assert.ok(path.split("/").length%2===0&&path.split("/").every(p=>/^[A-Za-z0-9_-]+$/.test(p)));
 const r=await fetch(base+path,{method:"PATCH",redirect:"error",headers:{Authorization:"Bearer owner","Content-Type":"application/json"},body:JSON.stringify({fields:encode(data)}),signal:AbortSignal.timeout(15000)});
 assert.equal(r.ok,true,"Fixture HTTP "+r.status+" "+path+" "+await r.text());
}
async function snap(){await sleep(100);const i=await read(reader.scope,await reader.acquireSnapshot(),reader.transport);assert.equal(i.status,"INVENTORY_LOCAL_COMPLETE",JSON.stringify(i));return i;}
async function clean(){
 guard();const r=await fetch("http://127.0.0.1:18780/emulator/v1/"+db+"/documents",{method:"DELETE",redirect:"error",signal:AbortSignal.timeout(15000)});assert.equal(r.ok,true,"Reset demo HTTP "+r.status);assert.equal((await snap()).documents.length,0);
}
function get(i,path){return i.documents.find(d=>d.path===path);}
const sport=i=>i.documents.filter(d=>!d.path.startsWith(archiveRoot+"/")&&d.path!=="playerCleanupPublicEpoch/global").map(d=>[d.path,d.data]);
async function fixtures(f,o){
 for(const [k,rs] of Object.entries(f.I))for(const r of rs)await seed(["teamEntries","withdrawalRegistrations"].includes(k)?r.id:k+"/"+r.id,r.data);
 for(const d of o.documents)await seed(d.path,d.data);
 await seed("playerCleanupPublicEpoch/global",{kind:"cleanup-public-epoch-v1",epoch:3,transition:"archive"});
 return snap();
}
function prepared(i,f,mode){const r=prepare(i,f.e,mode,actor,now);assert.equal(r.status,"ATOMIC_DELETE_PREPARED_LOCAL",JSON.stringify(r));return r.ticket;}
function buildCommitPlan(i,f,t,mode){const r=commit(i,f.e,mode,t,confirm(t));assert.equal(r.status,"ATOMIC_WRITE_PLAN_LOCAL",JSON.stringify(r));return r;}
async function committed(w,i){const r=await writer.commit(w,i);assert.equal(r.status,"COMMITTED_EMULATOR",JSON.stringify(r));assert.equal(r.writeCount,w.writes.length);return snap();}

const {projectIndividualEmulatorFence:projectFence,INDIVIDUAL_EMULATOR_MUTEX:mutex}=await import("../src/services/player/IndividualDeletionEmulatorFence.ts");
const {assertExclusivePlayerWriteAvailable,assertPlayerWriteUnlocked,acquirePlayerWriteLease,releasePlayerWriteLease,PLAYER_WRITE_MUTEX}=await import("../src/server/player/PlayerWriteCoordination.ts");
guard();assert.equal(process.env.LUDI_M04E4B_ISOLATED,"1");assert.equal(mutex,PLAYER_WRITE_MUTEX);
const app=initializeApp({projectId:project},"m04e4b"),admin=getFirestore(app);
after(async()=>{await admin.terminate();await deleteApp(app);});
async function acquire(action){
 guard();const token=randomUUID();
 await admin.runTransaction(async tx=>{await assertExclusivePlayerWriteAvailable(admin,tx);tx.create(admin.doc(mutex),{token,action,acquiredAt:FieldValue.serverTimestamp()});});
 return token;
}
async function fenced(action){
 const token=await acquire(action),full=await snap(),fence={inventory:full,token,action};
 return {i:projectFence(fence).inventory,fence};
}
test("lease e mutex esistenti: eliminazione e ripristino atomici B1 B2 B3",async()=>{
 for(const [f,o,mode,classification] of [[fixture(false),operational(),"season","B1"],[fixture(true),operational(),"season","B2"],[fixture(true,false),operational("past"),"definitive","B3"]]){
  await clean();report(o,classification==="B3"?"past":"now");const before=await fixtures(f,o);
  const lease=await acquirePlayerWriteLease(admin,"fixture-only");
  await assert.rejects(acquire("archive"),/Automatismi/);
  await releasePlayerWriteLease(admin,lease);
  const {i,fence}=await fenced("archive");
  await assert.rejects(acquire("archive"),/in corso/);
  await assert.rejects(acquirePlayerWriteLease(admin,"fixture-only"),/PLAYER_MERGE_BUSY/);
  await assert.rejects(admin.runTransaction(async tx=>{await assertPlayerWriteUnlocked(admin,tx);tx.create(admin.doc("testWrites/blocked"),{bad:true});}),/PLAYER_MERGE_BUSY/);
  assert.equal((await admin.doc("testWrites/blocked").get()).exists,false);
  const t=prepared(i,f,mode),w=buildCommitPlan(i,f,t,mode);
  const result=await writer.commit(w,i,fence);assert.equal(result.status,"COMMITTED_EMULATOR",JSON.stringify(result));assert.equal(result.writeCount,w.writes.length+1);
  const post=await snap();assert.equal(get(post,mutex),undefined);assert.equal(get(post,"playerCleanupPublicEpoch/global").data.epoch,4);
  const marker=get(post,"playerMergeTombstones/"+pid);
  const scoped="individualPlayerSeasonTombstones/sp_"+Buffer.from(JSON.stringify(["now",pid])).toString("base64url");
  if(classification==="B2"){
   assert.equal(marker,undefined);assert.equal(get(post,scoped).data.archiveId,w.archiveId);
   const {assertSeasonPlayerWritesAvailable:guard}=await import("../src/services/player/IndividualDeletionSeasonWriteGuard.ts");
   await assert.rejects(admin.runTransaction(async tx=>{await guard(admin,tx,"now",[pid,"other"]);tx.create(admin.doc("testWrites/blocked"),{bad:true});}),/INDIVIDUAL_SEASON_ARCHIVED/);
   assert.equal((await admin.doc("testWrites/blocked").get()).exists,false);
   await admin.runTransaction(tx=>guard(admin,tx,"past",[pid,pid]));
  }else{assert.equal(marker.data.archiveId,w.archiveId);assert.equal(get(post,scoped),undefined);}
  assert.equal(JSON.parse(get(post,archiveRoot+"/"+w.archiveId).data.payload).status,"ARCHIVED");
  const next=await fenced("restore"),r=prepareRestore(next.i,w.archiveId,cid,actor,now+2000);assert.equal(r.status,"ATOMIC_RESTORE_PREPARED_LOCAL",JSON.stringify(r));
  const q=restore(next.i,r.ticket,confirm(r.ticket,"RIPRISTINA",now+3000));assert.equal(q.status,"ATOMIC_WRITE_PLAN_LOCAL",JSON.stringify(q));
  const restored=await writer.commit(q,next.i,next.fence);assert.equal(restored.status,"COMMITTED_EMULATOR",JSON.stringify(restored));
  const final=await snap();assert.equal(get(final,mutex),undefined);assert.deepEqual(sport(final),sport(before));assert.equal(get(final,"playerCleanupPublicEpoch/global").data.epoch,5);assert.equal(get(final,"playerMergeTombstones/"+pid),undefined);
  if(classification==="B2"){
   assert.equal(get(final,scoped),undefined);
   const {assertSeasonPlayerWritesAvailable:guard}=await import("../src/services/player/IndividualDeletionSeasonWriteGuard.ts");
   await admin.runTransaction(tx=>guard(admin,tx,"now",[pid]));
  }
 }
});
test("mutex sostituito dopo lo snapshot: Commit respinto, nessuna cancellazione né sblocco",async()=>{
 await clean();const f=fixture(false),o=operational();report(o);await fixtures(f,o);
 const {i,fence}=await fenced("archive"),t=prepared(i,f,"season"),w=buildCommitPlan(i,f,t,"season");
 const replacement=randomUUID();await admin.doc(mutex).update({token:replacement});
 const changed=await snap(),result=await writer.commit(w,i,fence);assert.equal(result.status,"REJECTED_EMULATOR",JSON.stringify(result));
 const final=await snap();assert.equal(final.inventoryFingerprint,changed.inventoryFingerprint);assert.equal(get(final,mutex).data.token,replacement);assert.equal(get(final,archiveRoot+"/"+w.archiveId),undefined);
});
test("scrittore privilegiato non cooperante: evidenza del rischio reale, nuova scansione blocca un piano vecchio",async()=>{
 await clean();const f=fixture(false),o=operational();report(o);await fixtures(f,o);
 const {i,fence}=await fenced("archive"),t=prepared(i,f,"season"),w=buildCommitPlan(i,f,t,"season");
 // A raw Admin SDK writer can bypass rules and mutex. Demonstrate, not authorize.
 await admin.doc("testWrites/phantom").create({playerId:pid});
 const fresh=await snap();assert.ok(get(fresh,"testWrites/phantom"));
 await assert.rejects(writer.commit(w,i,{...fence,inventory:fresh}),/E4B_STALE_OR_OWNER/);
 const final=await snap();assert.equal(final.inventoryFingerprint,fresh.inventoryFingerprint);assert.equal(get(final,mutex).data.token,fence.token);
});

test("M04E4C2: ledger binario preservato nel Commit gRPC e nel ripristino, scrittura diretta rifiutata",async()=>{
 await clean();const f=fixture(false),o=operational();report(o);await fixtures(f,o);
 const g="playerCleanupAutonomousJobs/__production_gate",id="abcdef12-3456-4567-89ab-abcdef123456",j="playerCleanupAutonomousJobs/"+id,r="playerCleanupAutonomousRequests/"+id+"-prepare",oldActor="oldAdmin",digest="a".repeat(64);
 const sha=x=>createHash("sha256").update(x).digest("hex"),selection={competitionId:cid,playerIds:[pid]},b=Buffer.from(JSON.stringify(selection)),p=Buffer.from(JSON.stringify({phase:"prepare",action:"archive",...selection}));
 await seed(g,{kind:"cleanup-autonomous-production-v1",version:"a12",database:"default",enabled:true});
 await seed(j,{schemaVersion:2,jobId:id,adminUid:oldActor,action:"archive",selectionFingerprint:sha(b),planDigest:digest,status:"awaiting_confirmation",createdAtMs:1000,expiresAtMs:601000,workerToken:null,selectionPayload:{[tag]:"bytes",value:b.toString("base64")}});
 await seed(r,{kind:"cleanup-dispatch-v1",jobId:id,phase:"prepare",adminUid:oldActor,payload:{[tag]:"bytes",value:p.toString("base64")},fingerprint:sha(JSON.stringify([id,"prepare",oldActor,p.toString("base64")])),createdAtMs:1000,expiresAtMs:1201000,status:"succeeded",workerToken:null,result:{status:"awaiting_confirmation",planDigest:digest,changedDocuments:1}});
 assert.equal(prepare(await snap(),f.e,"season",actor,now).reason,"E3A_LEGACY_GATE");
 await seed(g,{kind:"cleanup-autonomous-production-v1",version:"a12",database:"default",enabled:false});
 const before=await snap(),original=[g,j,r].map(path=>get(before,path));
 assert.deepEqual(before.opaquePaths.sort(),[j,r].sort());
 const {i,fence}=await fenced("archive"),t=prepared(i,f,"season"),w=buildCommitPlan(i,f,t,"season");
 const corrupt={...w,writes:[{delete:prefix+j,currentDocument:{updateTime:get(i,j).updateTime}},...w.writes]};
 await assert.rejects(writer.commit(corrupt,i,fence),/E3A_LEGACY_WRITE/);
 const result=await writer.commit(w,i,fence);assert.equal(result.status,"COMMITTED_EMULATOR",JSON.stringify(result));
 const post=await snap();assert.deepEqual([g,j,r].map(path=>get(post,path)),original);
 const next=await fenced("restore"),ticket=prepareRestore(next.i,w.archiveId,cid,actor,now+2000);assert.equal(ticket.status,"ATOMIC_RESTORE_PREPARED_LOCAL",JSON.stringify(ticket));
 const q=restore(next.i,ticket.ticket,confirm(ticket.ticket,"RIPRISTINA",now+3000));assert.equal(q.status,"ATOMIC_WRITE_PLAN_LOCAL",JSON.stringify(q));
 assert.equal((await writer.commit(q,next.i,next.fence)).status,"COMMITTED_EMULATOR");
 const final=await snap();assert.deepEqual([g,j,r].map(path=>get(final,path)),original);assert.deepEqual(sport(final),sport(before));
});

test("M04E4D: epoch cambiato dopo lo snapshot, nessuna scrittura parziale o sblocco",async()=>{
 await clean();const f=fixture(false),o=operational();report(o);await fixtures(f,o);
 const {i,fence}=await fenced("archive"),t=prepared(i,f,"season"),w=buildCommitPlan(i,f,t,"season");
 await admin.doc("playerCleanupPublicEpoch/global").update({epoch:4,transition:"restore"});
 const changed=await snap(),result=await writer.commit(w,i,fence);assert.equal(result.status,"REJECTED_EMULATOR",JSON.stringify(result));
 const final=await snap();assert.equal(final.inventoryFingerprint,changed.inventoryFingerprint);
 assert.equal(get(final,mutex).data.token,fence.token);assert.equal(get(final,archiveRoot+"/"+w.archiveId),undefined);
});

test("M04E4E1: marcatore creato da altro writer prima del Commit impedisce ogni modifica",async()=>{
 await clean();const f=fixture(false),o=operational();report(o);await fixtures(f,o);
 const {i,fence}=await fenced("archive"),t=prepared(i,f,"season"),w=buildCommitPlan(i,f,t,"season");
 await seed("playerMergeTombstones/"+pid,{kind:"other",playerId:pid});
 const changed=await snap(),result=await writer.commit(w,i,fence);assert.equal(result.status,"REJECTED_EMULATOR",JSON.stringify(result));
 const final=await snap();assert.equal(final.inventoryFingerprint,changed.inventoryFingerprint);
 assert.equal(get(final,mutex).data.token,fence.token);assert.equal(get(final,archiveRoot+"/"+w.archiveId),undefined);
});

test("M04E4E2: conflitto sul marcatore B2, nessuna cancellazione parziale",async()=>{
 await clean();const f=fixture(true),o=operational();report(o);await fixtures(f,o);
 const {i,fence}=await fenced("archive"),t=prepared(i,f,"season"),w=buildCommitPlan(i,f,t,"season");
 const marker=w.writes.find(x=>x.update?.name.includes("/individualPlayerSeasonTombstones/"));
 assert.ok(marker);await seed(marker.update.name.slice(prefix.length),{kind:"other",playerId:pid});
 const changed=await snap(),result=await writer.commit(w,i,fence);assert.equal(result.status,"REJECTED_EMULATOR",JSON.stringify(result));
 const final=await snap();assert.equal(final.inventoryFingerprint,changed.inventoryFingerprint);
 assert.equal(get(final,mutex).data.token,fence.token);assert.equal(get(final,archiveRoot+"/"+w.archiveId),undefined);
 assert.ok(get(final,"players/"+pid));assert.ok(get(final,"seasonPlayers/roster-now"));
});


const {acquireIndividualCooperativeDemoFence:acquireA2,assertIndividualLegacyGateRetired:assertRetired,INDIVIDUAL_LEGACY_GATE:legacyGate}=await import("../src/server/player/IndividualDeletionCooperativeFence.ts");
const gateData=enabled=>({kind:"cleanup-autonomous-production-v1",version:"a12",database:"default",enabled});
test("FINAL7 A2: gate legacy obbligatoriamente disattivato, admin attivo, lease rispettato, nessuna cancellazione in caso di blocco",async()=>{
 await clean();
 await seed("admins/"+actor,{active:true});
 await assert.rejects(acquireA2(admin,actor,"archive"),/A2_LEGACY_GATE_NOT_RETIRED/);
 await seed(legacyGate,gateData(true));
 await assert.rejects(acquireA2(admin,actor,"archive"),/A2_LEGACY_GATE_NOT_RETIRED/);
 await seed(legacyGate,gateData(false));
 await assert.rejects(acquireA2(admin,"missing-admin","archive"),/A2_ADMIN_REVOKED/);
 const lease=await acquirePlayerWriteLease(admin,"a2-protected-writer");
 await assert.rejects(acquireA2(admin,actor,"archive"),/Automatismi/);
 await releasePlayerWriteLease(admin,lease);
 const token=await acquireA2(admin,actor,"archive");
 await assert.rejects(acquirePlayerWriteLease(admin,"a2-protected-writer"),/PLAYER_MERGE_BUSY/);
 await assert.rejects(admin.runTransaction(async tx=>{await assertPlayerWriteUnlocked(admin,tx);tx.create(admin.doc("testWrites/a2-blocked"),{bad:true});}),/PLAYER_MERGE_BUSY/);
 const full=await snap(),fence={inventory:full,token,action:"archive"};
 assert.equal(get(full,mutex).data.token,token);
 assert.equal(get(full,"testWrites/a2-blocked"),undefined);
 assert.ok(projectFence(fence));
 assert.equal(get(full,legacyGate).data.enabled,false);
});
test("FINAL7 A2: acquisizione concorrente, uno e un solo proprietario",async()=>{
 await clean();
 await seed(legacyGate,gateData(false));await seed("admins/"+actor,{active:true});
 const results=await Promise.allSettled([acquireA2(admin,actor,"archive"),acquireA2(admin,actor,"restore")]);
 assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
 assert.equal(results.filter(x=>x.status==="rejected").length,1);
 const token=results.find(x=>x.status==="fulfilled").value;
 assert.equal((await admin.doc(mutex).get()).get("token"),token);
});
test("FINAL7 A2: nuovo mutex collegato al Commit tipizzato con gate legacy immutato",async()=>{
 await clean();const f=fixture(false),o=operational();report(o);await fixtures(f,o);
 await seed(legacyGate,gateData(false));await seed("admins/"+actor,{active:true});
 const token=await acquireA2(admin,actor,"archive"),full=await snap(),fence={inventory:full,token,action:"archive"};
 const i=projectFence(fence).inventory,t=prepared(i,f,"season"),w=buildCommitPlan(i,f,t,"season");
 const beforeGate=get(full,legacyGate);
 const result=await writer.commit(w,i,fence);assert.equal(result.status,"COMMITTED_EMULATOR",JSON.stringify(result));
 const post=await snap();assert.equal(get(post,mutex),undefined);
 assert.deepEqual(get(post,legacyGate),beforeGate);
 assert.equal(get(post,"players/"+pid),undefined);
});
