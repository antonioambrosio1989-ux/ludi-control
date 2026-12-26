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
const scope={projectId:"demo-ludi-individual-m04e2b2",databaseId:"(default)"},prefix="projects/"+scope.projectId+"/databases/"+scope.databaseId+"/documents/";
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
const confirm=(t,word="ELIMINA",time=now+1000,uid=actor)=>({actorId:uid,confirmation:word,digest:t.digest,nowMs:time});

const {individualEmulatorCommitRequest:request,assertIndividualAtomicEmulatorIsolation:guard}=await import("../src/services/player/IndividualDeletionEmulatorAtomicWriter.ts");
const vars={NODE_ENV:"test",LUDI_M04E4B_ISOLATED:"1",LUDI_M04E2B2_ISOLATED:"1",LUDI_M04E3B_ISOLATED:"1",GCLOUD_PROJECT:scope.projectId,GOOGLE_CLOUD_PROJECT:scope.projectId,FIREBASE_ADMIN_PROJECT_ID:scope.projectId,NEXT_PUBLIC_FIREBASE_PROJECT_ID:scope.projectId,FIRESTORE_EMULATOR_HOST:"127.0.0.1:18780",VERCEL:undefined,VERCEL_ENV:undefined,CLOUD_RUN_JOB:undefined,K_SERVICE:undefined,GOOGLE_APPLICATION_CREDENTIALS:undefined,FIREBASE_AUTH_EMULATOR_HOST:undefined};
function isolated(fn){const previous={};for(const [k,v] of Object.entries(vars)){previous[k]=process.env[k];if(v===undefined)delete process.env[k];else process.env[k]=v;}try{return fn();}finally{for(const [k,v] of Object.entries(previous)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}}
function example(){const f=fixture(false),o=operational();report(o);const i=inv(source(f,o)),p=prepare(i,f.e,"season",actor,now);assert.equal(p.status,"ATOMIC_DELETE_PREPARED_LOCAL",JSON.stringify(p));const w=commit(i,f.e,"season",p.ticket,confirm(p.ticket));assert.equal(w.status,"ATOMIC_WRITE_PLAN_LOCAL",JSON.stringify(w));return {i,w};}

const {projectIndividualEmulatorFence:project,INDIVIDUAL_EMULATOR_MUTEX:mutex}=await import("../src/services/player/IndividualDeletionEmulatorFence.ts");
const token="abcdef12-3456-4567-89ab-abcdef123456";
const data={token,action:"archive",acquiredAt:{[tag]:"timestamp",value:t0}};
function locked(f,o,other=[]){return inv([...source(f,o),raw(mutex,data),...other]);}
test("proiezione del solo mutex posseduto, precondizione e rilascio nello stesso Commit",()=>isolated(()=>{
 const f=fixture(false),o=operational();report(o);const before=inv(source(f,o)),full=locked(f,o),fence={inventory:full,token,action:"archive"},i=project(fence).inventory;
 assert.equal(i.inventoryFingerprint,before.inventoryFingerprint);
 const t=prepare(i,f.e,"season",actor,now).ticket,w=commit(i,f.e,"season",t,confirm(t));
 assert.equal(w.status,"ATOMIC_WRITE_PLAN_LOCAL");
 assert.throws(()=>request(w,i),/E4B_FENCE_REQUIRED/);
 const r=request(w,i,fence);assert.equal(r.writes.length,w.writes.length+1);
 assert.deepEqual(r.writes.at(-1),{delete:prefix+mutex,currentDocument:{updateTime:{seconds:String(Date.parse(t0.slice(0,19)+"Z")/1000),nanos:1}}});
 assert.equal(r.writes.at(-2).update.name,prefix+archiveRoot+"/"+w.archiveId);
}));
test("rifiuta token estraneo, azione errata, modifica inventario e sottoalbero inatteso",()=>isolated(()=>{
 const f=fixture(false),o=operational();report(o);const full=locked(f,o),fence={inventory:full,token,action:"archive"};
 assert.throws(()=>project({...fence,token:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}),/E4B_OWNER/);
 assert.throws(()=>project({...fence,action:"restore"}),/E4B_OWNER/);
 assert.throws(()=>project({...fence,inventory:{...full,inventoryFingerprint:"fake"}}),/E4B_SNAPSHOT/);
 assert.throws(()=>project({...fence,inventory:locked(f,o,[raw(mutex+"/sub/item",{})])}),/E4B_TOPOLOGY/);
 assert.throws(()=>project({...fence,inventory:locked(f,o,[raw("playerMergeAutomationLocks/a",{})])}),/E4B_BLOCKER/);
 const i=project(fence).inventory,t=prepare(i,f.e,"season",actor,now).ticket,w=commit(i,f.e,"season",t,confirm(t));
 assert.throws(()=>request(w,i,{...fence,inventory:locked(f,o,[raw("unexpected/ref",{playerId:pid})])}),/E4B_STALE_OR_OWNER/);
}));
test("fuori dalla demo il nuovo protocollo resta chiuso",()=>isolated(()=>{
 const f=fixture(false),o=operational(),full=locked(f,o);delete process.env.LUDI_M04E4B_ISOLATED;
 assert.throws(()=>project({inventory:full,token,action:"archive"}),/E4B_EMULATOR_ONLY/);
}));
