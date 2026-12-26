import test from "node:test";
import assert from "node:assert/strict";
import {registerHooks} from "node:module";
import {createHash,randomUUID} from "node:crypto";
registerHooks({resolve(s,c,n){if(s.startsWith("@/src/"))return n(new URL("../"+s.slice(2)+".ts",import.meta.url).href,c);if(/IndividualDeletion(?:Tombstone|RegistryPlan|OperationalPlan|SportingReferences|VotingReferences|UnifiedPlan|Projection|ArchiveProtocol|FirestoreCodec|InventoryReader|LegacyLedger|PublicEpoch|AtomicPlan|EmulatorFence|TrustedEvidence|ProductionCommitPreview)\.ts$/.test(c.parentURL??"")&&s.startsWith(".")&&!s.endsWith(".ts"))return n(s+".ts",c);return n(s,c);}});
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
const scope={projectId:"ludi-os",databaseId:"default"},prefix="projects/"+scope.projectId+"/databases/"+scope.databaseId+"/documents/";
const t0="2026-12-24T00:00:00.000000001Z",t1="2026-12-24T00:00:00.000000002Z",t2="2026-12-24T00:00:00.000000003Z",actor="admin-a",now=1000000;
const raw=(path,data,version=t0)=>({name:prefix+path,fields:encode(data),createTime:t0,updateTime:version});
function inv(raws) {
 const documents=raws.map(r=>decode(r,scope)).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
 const paths=new Set(documents.map(d=>d.path)),cs=new Set(),ms=new Set();
 for(const p of paths){const a=p.split("/");for(let j=1;j<a.length;j+=2){cs.add(a.slice(0,j).join("/"));if(j>1&&!paths.has(a.slice(0,j-1).join("/")))ms.add(a.slice(0,j-1).join("/"));}}
 const collections=[...cs].sort(),missing=[...ms].sort(),documentsFingerprint=fp(scope,documents),inventoryFingerprint=createHash("sha256").update(JSON.stringify({scope,documentsFingerprint,missing,collections})).digest("hex");
 return {status:"INVENTORY_LOCAL_COMPLETE",scope,readTime:"2026-12-24T00:00:01.000000000Z",documents,missingAncestors:missing,collections,opaquePaths:[],documentsFingerprint,inventoryFingerprint,productionWriteAuthorized:false,transportVerificationRequired:true};
}
function source(f,o){return [raw("playerCleanupPublicEpoch/global",{kind:"cleanup-public-epoch-v1",epoch:3,transition:"archive"}),...Object.entries(f.I).flatMap(([k,rs])=>rs.map(r=>raw(["teamEntries","withdrawalRegistrations"].includes(k)?r.id:k+"/"+r.id,r.data))),...o.documents.map(d=>raw(d.path,d.data))];}
function apply(rs,writes,version=t1){
 const map=new Map(rs.map(r=>[r.name,structuredClone(r)]));
 for(const w of writes){const name=w.delete??w.update.name,old=map.get(name);
  if(old)assert.equal(w.currentDocument.updateTime,old.updateTime);
  else assert.deepEqual(w.currentDocument,{exists:false});
  if(w.delete)map.delete(name);else map.set(name,{...w.update,createTime:old?.createTime??version,updateTime:version});
 }
 return [...map.values()];
}
const confirm=(t,word="ELIMINA",time=now+1000,uid=actor)=>({actorId:uid,confirmation:word,digest:t.digest,nowMs:time});
function prep(f,rs,mode="season"){const p=prepare(inv(rs),f.e,mode,actor,now);assert.equal(p.status,"ATOMIC_DELETE_PREPARED_LOCAL",JSON.stringify(p));return p.ticket;}
function planCommit(f,rs,mode="season"){const t=prep(f,rs,mode),p=commit(inv(rs),f.e,mode,t,confirm(t));assert.equal(p.status,"ATOMIC_WRITE_PLAN_LOCAL",JSON.stringify(p));return {t,p};}
const logical=rs=>inv(rs).documents.filter(d=>!d.path.startsWith(archiveRoot+"/")&&d.path!=="playerCleanupPublicEpoch/global").map(d=>[d.path,d.data]);
const {prepareIndividualProductionPreview:preview,previewIndividualProductionCommit:commitPreview}=await import("../src/services/player/IndividualDeletionProductionCommitPreview.ts");
const {deriveIndividualDeletionEvidence:derive}=await import("../src/services/player/IndividualDeletionTrustedEvidence.ts");
const mutex="playerMergeLocks/global",gate="playerCleanupAutonomousJobs/__production_gate";
const gateData={kind:"cleanup-autonomous-production-v1",version:"a12",database:"default",enabled:false};
function makeFence(rs,action="archive",token=randomUUID()){
 return {inventory:inv([...rs,raw(mutex,{token,action,acquiredAt:{[tag]:"timestamp",value:t0}})]),token,action};
}
function seedFixture(f,o){
 return [...source(f,o),raw(gate,gateData),raw("admins/"+actor,{active:true}),raw("teams/team",{name:"Team"})];
}
const select=(mode="season")=>({kind:"delete",competitionId:cid,playerId:pid,mode});
test("produzione simulata B1 B2 B3: piano da inventario, archivio e rilascio mutex, ripristino esatto",()=>{
 for(const [f,o,mode,classification] of [[fixture(false),operational(),"season","B1"],[fixture(true),operational(),"season","B2"],[fixture(true,false),{documents:[]},"definitive","B3"]]){
  if(classification!=="B3")report(o);
  const original=seedFixture(f,o),fence=makeFence(original),p=preview(fence,actor,now,select(mode));
  assert.equal(p.status,"ATOMIC_DELETE_PREPARED_LOCAL",JSON.stringify(p));
  assert.equal(p.ticket.intent.classification,classification);
  const r=commitPreview(fence,p.ticket,actor,"ELIMINA",now+1000);
  assert.equal(r.status,"PRODUCTION_COMMIT_PREVIEW_LOCAL",JSON.stringify(r));
  assert.equal(r.productionWriteAuthorized,false);
  assert.deepEqual(r.request.writes.at(-1),{delete:prefix+mutex,currentDocument:{updateTime:t0}});
  const lock=raw(mutex,{token:fence.token,action:"archive",acquiredAt:{[tag]:"timestamp",value:t0}});
  const next=apply([...original,lock],r.request.writes);
  assert.equal(next.some(x=>x.name===prefix+mutex),false);
  assert.equal(inv(next).documents.find(x=>x.path==="playerCleanupPublicEpoch/global").data.epoch,4);
  const restoreFence=makeFence(next,"restore"),q=preview(restoreFence,actor,now+2000,{kind:"restore",archiveId:r.archiveId,competitionId:cid});
  assert.equal(q.status,"ATOMIC_RESTORE_PREPARED_LOCAL",JSON.stringify(q));
  const rr=commitPreview(restoreFence,q.ticket,actor,"RIPRISTINA",now+3000);
  assert.equal(rr.status,"PRODUCTION_COMMIT_PREVIEW_LOCAL",JSON.stringify(rr));
  const restored=apply([...next,raw(mutex,{token:restoreFence.token,action:"restore",acquiredAt:{[tag]:"timestamp",value:t0}})],rr.request.writes,t2);
  assert.deepEqual(logical(restored),logical(original));
 }
});
test("gate attivo o mancante, amministratore non attivo, lock estraneo e conferme errate bloccano",()=>{
 const f=fixture(false),o=operational();report(o);const rs=seedFixture(f,o),fence=makeFence(rs);
 const p=preview(fence,actor,now,select());assert.equal(p.status,"ATOMIC_DELETE_PREPARED_LOCAL",JSON.stringify(p));
 for(const bad of [
  makeFence(rs.filter(r=>r.name!==prefix+gate)),
  makeFence(rs.map(r=>r.name===prefix+gate?raw(gate,{...gateData,enabled:true}):r)),
  makeFence(rs.map(r=>r.name===prefix+"admins/"+actor?raw("admins/"+actor,{active:false}):r)),
  {...fence,token:randomUUID()},
  {...fence,inventory:{...fence.inventory,scope:{projectId:"ludi-staging",databaseId:"default"}}}
 ])assert.equal(preview(bad,actor,now,select()).status,"REVIEW");
 for(const [word,time,uid] of [["ELIMINA!",now+1000,actor],["ELIMINA",now+700000,actor],["ELIMINA",now+1000,"unknown"]]){
  const r=commitPreview(fence,p.ticket,uid,word,time);assert.equal(r.status,"REVIEW");assert.equal(r.request,undefined);
 }
 const changed=makeFence([...rs,raw("unrelated/doc",{changed:true})],"archive",fence.token);
 assert.equal(commitPreview(changed,p.ticket,actor,"ELIMINA",now+1000).status,"REVIEW");
});
test("evidenza reale: rosa attiva, premio, altra competizione e doppio storico non autorizzano",()=>{
 const f=fixture(false),o=operational();report(o);const rs=seedFixture(f,o);
 const busy=rs.map(r=>r.name===prefix+"seasonPlayers/roster-now"?raw("seasonPlayers/roster-now",{...f.I.seasonPlayers[0].data,status:"active"}):r);
 assert.equal(preview(makeFence(busy),actor,now,select()).status,"REVIEW");
 const award=[...rs,raw("hallOfFame/award",{competitionId:cid,seasonId:"now",playerId:pid,category:"Miglior portiere"})];
 assert.equal(derive(inv(award),cid,pid).recognitions[0].label,"Miglior portiere");
 assert.equal(preview(makeFence(award),actor,now,select()).status,"REVIEW");
 assert.throws(()=>derive(inv(rs),"other",pid));
 const h=[...rs,raw("historicalPlayerSeasonStats/overlap",{competitionId:cid,seasonId:"now",playerId:pid,...stats})];
 assert.equal(derive(inv(h),cid,pid).complete,false);
 assert.equal(preview(makeFence(h),actor,now,select()).status,"REVIEW");
});
