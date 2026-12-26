import test,{after} from "node:test";
import assert from "node:assert/strict";
import {registerHooks} from "node:module";
import {createHash} from "node:crypto";
registerHooks({resolve(s,c,n){if(s.startsWith("@/src/"))return n(new URL("../"+s.slice(2)+".ts",import.meta.url).href,c);if(/IndividualDeletion(?:Tombstone|RegistryPlan|OperationalPlan|SportingReferences|VotingReferences|UnifiedPlan|Projection|ArchiveProtocol|FirestoreCodec|InventoryReader|LegacyLedger|PublicEpoch|AtomicPlan|EmulatorGrpcReader|EmulatorAtomicWriter|EmulatorFence)\.ts$/.test(c.parentURL??"")&&s.startsWith(".")&&!s.endsWith(".ts"))return n(s+".ts",c);return n(s,c);}});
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
test("Commit reale B1/B2/B3 con archivio, tipi nativi, ripristino esatto e idempotenza",async()=>{
 for(const [f,o,mode,classification] of [[fixture(false),operational(),"season","B1"],[fixture(true),operational(),"season","B2"],[fixture(true,false),operational("past"),"definitive","B3"]]){
  await clean();report(o,classification==="B3"?"past":"now");
  Object.assign(f.I.playerPrivateProfiles[0].data,{createdAt:{[tag]:"timestamp",value:"2026-01-02T03:04:05.123456000Z"},large:{[tag]:"int64",value:"9007199254740993"},integralDouble:{[tag]:"double",value:7},nested:{arr:[true,null,"x"],geo:{[tag]:"geo",value:{latitude:40.7,longitude:14.5}}}});
  const before=await fixtures(f,o),t=prepared(before,f,mode),w=buildCommitPlan(before,f,t,mode);assert.equal(t.intent.classification,classification);
  const post=await committed(w,before),a=get(post,archiveRoot+"/"+w.archiveId);assert.ok(a);assert.equal(JSON.parse(a.data.payload).status,"ARCHIVED");
  assert.equal(get(post,"playerCleanupPublicEpoch/global").data.epoch,4);
  for(const x of w.writes){const path=(x.delete??x.update.name).slice(prefix.length);if(x.delete)assert.equal(get(post,path),undefined);else assert.deepEqual(encode(get(post,path).data),x.update.fields);}
  assert.deepEqual(get(post,"players/other").data,get(before,"players/other").data);
  const again=commit(post,f.e,mode,t,confirm(t));assert.equal(again.status,"ALREADY_COMMITTED_LOCAL",JSON.stringify(again));assert.deepEqual(again.writes,[]);
  const r=prepareRestore(post,w.archiveId,cid,actor,now+2000);assert.equal(r.status,"ATOMIC_RESTORE_PREPARED_LOCAL",JSON.stringify(r));
  const q=restore(post,r.ticket,confirm(r.ticket,"RIPRISTINA",now+3000));assert.equal(q.status,"ATOMIC_WRITE_PLAN_LOCAL",JSON.stringify(q));
  const final=await committed(q,post);assert.deepEqual(sport(final),sport(before));
  assert.equal(get(final,"playerCleanupPublicEpoch/global").data.epoch,5);
  const restoredArchive=get(final,archiveRoot+"/"+w.archiveId);assert.equal(JSON.parse(restoredArchive.data.payload).status,"RESTORED");
  assert.equal(restore(final,r.ticket,confirm(r.ticket,"RIPRISTINA",now+3000)).status,"ALREADY_RESTORED_LOCAL");
 }
});
test("conflitto reale updateTime: nessuna scrittura parziale e nessun archivio",async()=>{
 await clean();const f=fixture(false),o=operational();report(o);const before=await fixtures(f,o),t=prepared(before,f,"season"),w=buildCommitPlan(before,f,t,"season");
 const target=w.writes.find(x=>x.delete)?.delete.slice(prefix.length);assert.ok(target);await sleep(100);await seed(target,{...get(before,target).data,concurrentChange:true});
 const changed=await snap(),r=await writer.commit(w,before);assert.equal(r.status,"REJECTED_EMULATOR",JSON.stringify(r));
 const final=await snap();assert.equal(final.inventoryFingerprint,changed.inventoryFingerprint);assert.equal(get(final,archiveRoot+"/"+w.archiveId),undefined);
});
test("conflitto reale exists:false su ripristino: nessuna scrittura parziale né cambio archivio",async()=>{
 await clean();const f=fixture(false),o=operational();report(o);const before=await fixtures(f,o),t=prepared(before,f,"season"),w=buildCommitPlan(before,f,t,"season"),post=await committed(w,before);
 const r=prepareRestore(post,w.archiveId,cid,actor,now+2000);assert.equal(r.status,"ATOMIC_RESTORE_PREPARED_LOCAL",JSON.stringify(r));const q=restore(post,r.ticket,confirm(r.ticket,"RIPRISTINA",now+3000));assert.equal(q.status,"ATOMIC_WRITE_PLAN_LOCAL",JSON.stringify(q));
 const path=q.writes.find(x=>x.currentDocument.exists===false)?.update.name.slice(prefix.length);assert.ok(path);await seed(path,{conflict:true});
 const changed=await snap(),result=await writer.commit(q,post);assert.equal(result.status,"REJECTED_EMULATOR",JSON.stringify(result));const final=await snap();
 assert.equal(final.inventoryFingerprint,changed.inventoryFingerprint);assert.equal(JSON.parse(get(final,archiveRoot+"/"+w.archiveId).data.payload).status,"ARCHIVED");
});
