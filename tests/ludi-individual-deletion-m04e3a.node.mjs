import test from "node:test";
import assert from "node:assert/strict";
import {registerHooks} from "node:module";
import {createHash} from "node:crypto";
registerHooks({resolve(s,c,n){if(s.startsWith("@/src/"))return n(new URL("../"+s.slice(2)+".ts",import.meta.url).href,c);if(/IndividualDeletion(?:Tombstone|RegistryPlan|OperationalPlan|SportingReferences|VotingReferences|UnifiedPlan|Projection|ArchiveProtocol|FirestoreCodec|InventoryReader|LegacyLedger|PublicEpoch|AtomicPlan)\.ts$/.test(c.parentURL??"")&&s.startsWith(".")&&!s.endsWith(".ts"))return n(s+".ts",c);return n(s,c);}});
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
const scope={projectId:"demo-ludi-m04e3a",databaseId:"(default)"},prefix="projects/"+scope.projectId+"/databases/"+scope.databaseId+"/documents/";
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
test("B1 B2 B3: archivio e trasformazioni nello stesso piano; ripristino tipizzato identico",()=>{
 for(const [f,o,mode,classification] of [[fixture(false),operational(),"season","B1"],[fixture(true),operational(),"season","B2"],[fixture(true,false),operational("past"),"definitive","B3"]]){
  report(o,classification==="B3"?"past":"now");
  const original=source(f,o),{t,p}=planCommit(f,original,mode);
  assert.equal(t.intent.classification,classification);assert.equal(p.productionWriteAuthorized,false);assert.equal(p.requiresWriteFence,true);assert.equal(p.requiresAtomicCommit,true);
  const aw=p.writes.at(-1);assert.deepEqual(aw.currentDocument,{exists:false});
  assert.deepEqual(p.writes.at(-2).currentDocument,{updateTime:t0});
  const post=apply(original,p.writes);assert.equal(inv(post).documents.find(d=>d.path==="playerCleanupPublicEpoch/global").data.epoch,4);
  const repeat=commit(inv(post),f.e,mode,t,confirm(t));assert.equal(repeat.status,"ALREADY_COMMITTED_LOCAL",JSON.stringify(repeat));assert.deepEqual(repeat.writes,[]);
  const r=prepareRestore(inv(post),p.archiveId,cid,actor,now+2000);assert.equal(r.status,"ATOMIC_RESTORE_PREPARED_LOCAL",JSON.stringify(r));
  const q=restore(inv(post),r.ticket,confirm(r.ticket,"RIPRISTINA",now+3000));assert.equal(q.status,"ATOMIC_WRITE_PLAN_LOCAL",JSON.stringify(q));assert.equal(q.archiveStatus,"RESTORED");
  assert.deepEqual(q.writes.at(-1).currentDocument,{updateTime:t1});
  const final=apply(post,q.writes,t2);assert.deepEqual(logical(final),logical(original));
  assert.deepEqual(inv(final).documents.find(d=>d.path==="playerCleanupPublicEpoch/global").data,{kind:"cleanup-public-epoch-v1",epoch:5,transition:"restore"});
  assert.equal(restore(inv(final),r.ticket,confirm(r.ticket,"RIPRISTINA",now+3000)).status,"ALREADY_RESTORED_LOCAL");
 }
});
test("versione cambiata senza modifica del contenuto e nuovo documento bloccano",()=>{
 const f=fixture(false),o=operational();report(o);const rs=source(f,o),t=prep(f,rs);
 for(const changed of [[{...rs[0],updateTime:t1},...rs.slice(1)],[...rs,raw("unknown/item",{data:pid})]]){const p=commit(inv(changed),f.e,"season",t,confirm(t));assert.equal(p.reason,"E3A_STALE_VERSION");assert.deepEqual(p.writes,[]);}
});
test("conferma esatta, actor, digest, scadenza, ticket alterato",()=>{
 const f=fixture(false),o=operational();report(o);const rs=source(f,o),t=prep(f,rs);
 for(const [ticket,c] of [[t,confirm(t,"elimina")],[t,confirm(t,"ELIMINA",now+1000,"other")],[t,confirm(t,"ELIMINA",now+99999999)],[{...t,inventoryFingerprint:"fake"},confirm(t)],[t,{...confirm(t),digest:"bad"}]])assert.equal(commit(inv(rs),f.e,"season",ticket,c).status,"REVIEW");
});
test("archivio non verificato, binario opaco e inventario alterato bloccano",()=>{
 const f=fixture(false),o=operational();report(o);const rs=source(f,o);
 for(const i of [inv([...rs,raw(archiveRoot+"/bad",{payload:"fake"})]),inv([...rs,raw("unknown/bin",{payload:{[tag]:"bytes",value:"YQ=="}})]),{...inv(rs),inventoryFingerprint:"bad"}]){
  const p=prepare(i,f.e,"season",actor,now);assert.equal(p.status,"REVIEW",JSON.stringify(p));assert.deepEqual(p.writes,[]);
 }
});
test("restore conflitto di versione, competizione e mutazione sportiva",()=>{
 const f=fixture(false),o=operational();report(o);const rs=source(f,o),{p}=planCommit(f,rs),post=apply(rs,p.writes);
 assert.equal(prepareRestore(inv(post),p.archiveId,"other",actor,now+2000).status,"REVIEW");
 const r=prepareRestore(inv(post),p.archiveId,cid,actor,now+2000);assert.equal(r.status,"ATOMIC_RESTORE_PREPARED_LOCAL");
 const newer=post.map(x=>x.name.endsWith("/"+p.archiveId)?{...x,updateTime:t2}:x);
 assert.equal(restore(inv(newer),r.ticket,confirm(r.ticket,"RIPRISTINA",now+3000)).reason,"E3A_STALE_VERSION");
 assert.equal(prepareRestore(inv([...post,raw("unknown/extra",{new:true})]),p.archiveId,cid,actor,now+2000).status,"REVIEW");
});

// M04E4C2: production-shaped, synthetic legacy ledgers; no production writes.
const legacyGate="playerCleanupAutonomousJobs/__production_gate";
const legacyId="abcdef12-3456-4567-89ab-abcdef123456";
const legacyJob="playerCleanupAutonomousJobs/"+legacyId,legacyReq="playerCleanupAutonomousRequests/"+legacyId+"-prepare";
const sha=x=>createHash("sha256").update(x).digest("hex");
function legacy(enabled=false){
 const selection={competitionId:cid,playerIds:[pid]},b=Buffer.from(JSON.stringify(selection)),payload=Buffer.from(JSON.stringify({phase:"prepare",action:"archive",...selection})),digest="a".repeat(64),actor="oldAdmin";
 return [raw(legacyGate,{kind:"cleanup-autonomous-production-v1",version:"a12",database:"default",enabled}),
 raw(legacyJob,{schemaVersion:2,jobId:legacyId,adminUid:actor,action:"archive",selectionFingerprint:sha(b),planDigest:digest,status:"awaiting_confirmation",createdAtMs:1000,expiresAtMs:601000,workerToken:null,selectionPayload:{[tag]:"bytes",value:b.toString("base64")}}),
 raw(legacyReq,{kind:"cleanup-dispatch-v1",jobId:legacyId,phase:"prepare",adminUid:actor,payload:{[tag]:"bytes",value:payload.toString("base64")},fingerprint:sha(JSON.stringify([legacyId,"prepare",actor,payload.toString("base64")])),createdAtMs:1000,expiresAtMs:1201000,status:"succeeded",workerToken:null,result:{status:"awaiting_confirmation",planDigest:digest,changedDocuments:1}})];
}
function bytesInv(rs){
 const i=inv(rs);
 const has=v=>v&&typeof v==="object"&&(v[tag]==="bytes"||Object.values(v).some(has));
 return {...i,opaquePaths:i.documents.filter(d=>has(d.data)).map(d=>d.path).sort()};
}
function modify(row,patch){const d=decode(row,scope);return raw(d.path,{...d.data,...patch},row.updateTime);}
test("M04E4C2: B1 B2 B3 preservano i vecchi registri esatti durante eliminazione e ripristino",()=>{
 for(const [f,o,mode,classification] of [[fixture(false),operational(),"season","B1"],[fixture(true),operational(),"season","B2"],[fixture(true,false),operational("past"),"definitive","B3"]]){
  report(o,classification==="B3"?"past":"now");const rows=legacy(),rs=[...source(f,o),...rows],i=bytesInv(rs);
  const a=prepare(i,f.e,mode,actor,now);assert.equal(a.status,"ATOMIC_DELETE_PREPARED_LOCAL",JSON.stringify(a));
  const w=commit(i,f.e,mode,a.ticket,confirm(a.ticket));assert.equal(w.status,"ATOMIC_WRITE_PLAN_LOCAL",JSON.stringify(w));
  assert.ok(w.writes.every(x=>!String(x.delete??x.update.name).includes("playerCleanupAutonomous")));
  const post=apply(rs,w.writes),r=prepareRestore(bytesInv(post),w.archiveId,cid,actor,now+2000);assert.equal(r.status,"ATOMIC_RESTORE_PREPARED_LOCAL",JSON.stringify(r));
  const q=restore(bytesInv(post),r.ticket,confirm(r.ticket,"RIPRISTINA",now+3000));assert.equal(q.status,"ATOMIC_WRITE_PLAN_LOCAL",JSON.stringify(q));
  const final=apply(post,q.writes,t2);assert.deepEqual(final.filter(x=>x.name.includes("playerCleanupAutonomous")),rows);
 }
});
test("M04E4C2: gate attivo, gate mancante, richiesta non conclusa, job ancora valido o in coda bloccano",()=>{
 const f=fixture(false),o=operational();report(o);const rs=source(f,o),[g,j,r]=legacy();
 for(const [rows,reason] of [[legacy(true),"E3A_LEGACY_GATE"],[[j,r],"E3A_LEGACY_GATE"],[[g,modify(j,{status:"queued"}),r],"E3A_LEGACY_ACTIVE"],[[g,modify(j,{createdAtMs:Date.parse(t0),expiresAtMs:Date.parse(t0)+600000}),r],"E3A_LEGACY_ACTIVE"]]){
  const p=prepare(bytesInv([...rs,...rows]),f.e,"season",actor,now);assert.equal(p.reason,reason,JSON.stringify(p));assert.deepEqual(p.writes,[]);
 }
 const pending=decode(r,scope).data;delete pending.result;pending.status="pending";
 assert.equal(prepare(bytesInv([...rs,g,j,raw(legacyReq,pending)]),f.e,"season",actor,now).reason,"E3A_LEGACY_ACTIVE");
});
test("M04E4C2: payload alterato, campi inattesi, topologia, legame job/richiesta e binari estranei bloccano",()=>{
 const f=fixture(false),o=operational();report(o);const rs=source(f,o),[g,j,r]=legacy();
 for(const rows of [[g,modify(j,{selectionFingerprint:"f".repeat(64)}),r],[g,j,modify(r,{unknown:{[tag]:"bytes",value:"YQ=="}})],[g,j,r,raw(legacyJob+"/sub/item",{})],[g,r],[g,j,modify(r,{adminUid:"another"})],[g,j,r,raw("unknown/item",{data:{[tag]:"bytes",value:"YQ=="}})]]){
  const p=prepare(bytesInv([...rs,...rows]),f.e,"season",actor,now);assert.equal(p.status,"REVIEW",JSON.stringify(p));assert.deepEqual(p.writes,[]);
 }
 const i=bytesInv([...rs,g,j,r]);assert.equal(prepare({...i,opaquePaths:[]},f.e,"season",actor,now).reason,"E3A_OPAQUE_REFERENCE");
});
test("M04E4C2: le versioni dei registri legacy restano vincolate al ticket",()=>{
 const f=fixture(false),o=operational();report(o);const rs=[...source(f,o),...legacy()],i=bytesInv(rs);
 const a=prepare(i,f.e,"season",actor,now);assert.equal(a.status,"ATOMIC_DELETE_PREPARED_LOCAL");
 const newer=rs.map(x=>x.name===prefix+legacyJob?{...x,updateTime:t1}:x);
 assert.equal(commit(bytesInv(newer),f.e,"season",a.ticket,confirm(a.ticket)).reason,"E3A_STALE_VERSION");
});
test("M04E4C2: job committed e richiesta execute verificati insieme, incoerenza epoch bloccata",()=>{
 const f=fixture(false),o=operational();report(o);const rs=source(f,o),[g,j,r]=legacy(),digest="a".repeat(64),b=Buffer.from(JSON.stringify({phase:"execute",planDigest:digest})),oldActor="oldAdmin";
 const committed=modify(j,{status:"committed",commit:{batchId:"batch-"+"b".repeat(64),changedDocuments:1,epoch:3}});
 const request=raw("playerCleanupAutonomousRequests/"+legacyId+"-execute",{kind:"cleanup-dispatch-v1",jobId:legacyId,phase:"execute",adminUid:oldActor,payload:{[tag]:"bytes",value:b.toString("base64")},fingerprint:sha(JSON.stringify([legacyId,"execute",oldActor,b.toString("base64")])),createdAtMs:1000,expiresAtMs:1201000,status:"succeeded",workerToken:null,result:{status:"committed",planDigest:digest,changedDocuments:1,epoch:3},launch:{state:"bound",nonce:legacyId,executionName:"ludi-cleanup-autonomous-prod-abcde"}});
 assert.equal(prepare(bytesInv([...rs,g,committed,r,request]),f.e,"season",actor,now).status,"ATOMIC_DELETE_PREPARED_LOCAL");
 assert.equal(prepare(bytesInv([...rs,g,committed,r,modify(request,{result:{status:"committed",planDigest:digest,changedDocuments:1,epoch:4}})]),f.e,"season",actor,now).reason,"E3A_LEGACY_BINDING");
});

test("M04E4D: epoch mancante, malformato, altro documento o sottoalbero bloccano",()=>{
 const f=fixture(false),o=operational();report(o);const rs=source(f,o),path="playerCleanupPublicEpoch/global",base=rs.filter(r=>!r.name.endsWith("/"+path)),valid={kind:"cleanup-public-epoch-v1",epoch:3,transition:"archive"};
 for(const rows of [base,...[{epoch:0},{epoch:3.5},{epoch:{[tag]:"double",value:3}},{epoch:{[tag]:"int64",value:"9007199254740993"}},{kind:"unknown"},{transition:"bootstrap"},{extra:true}].map(p=>[...base,raw(path,{...valid,...p})]),[...rs,raw("playerCleanupPublicEpoch/other",valid)],[...rs,raw(path+"/sub/item",{x:1})]]){
  const a=prepare(inv(rows),f.e,"season",actor,now);assert.equal(a.status,"REVIEW",JSON.stringify(a));assert.deepEqual(a.writes,[]);
 }
 for(const v of [{kind:valid.kind,epoch:1},{kind:valid.kind,epoch:1,transition:"bootstrap"}]){
  const {p}=planCommit(f,[...base,raw(path,v)]);assert.equal(p.writes.at(-2).update.fields.epoch.integerValue,"2");
 }
});
test("M04E4D: overflow e modifiche concorrenti del marcatore non autorizzano scritture",()=>{
 const f=fixture(false),o=operational();report(o);const rs=source(f,o),path="playerCleanupPublicEpoch/global",base=rs.filter(r=>!r.name.endsWith("/"+path)),t=prep(f,rs);
 const maximum=[...base,raw(path,{kind:"cleanup-public-epoch-v1",epoch:Number.MAX_SAFE_INTEGER,transition:"archive"})],tm=prep(f,maximum);
 const limit=commit(inv(maximum),f.e,"season",tm,confirm(tm));assert.equal(limit.reason,"E3A_EPOCH_LIMIT");assert.deepEqual(limit.writes,[]);
 const changed=[...base,raw(path,{kind:"cleanup-public-epoch-v1",epoch:4,transition:"restore"},t1)];
 assert.equal(commit(inv(changed),f.e,"season",t,confirm(t)).reason,"E3A_STALE_VERSION");
});

test("M04E4E2: marcatore stagionale e archivio devono essere correlati; orfano o alterato blocca",()=>{
 const f=fixture(true),o=operational();report(o);
 const before=source(f,o),{p}=planCommit(f,before),post=apply(before,p.writes);
 const marker=post.find(r=>r.name.includes("/individualPlayerSeasonTombstones/"));assert.ok(marker);
 for(const rs of [post.filter(r=>r!==marker),post.map(r=>r===marker?modify(r,{archiveId:"abcdef12-3456-4567-89ab-abcdef123456"}):r),post.filter(r=>!r.name.endsWith("/"+p.archiveId))]){
  assert.equal(prepareRestore(inv(rs),p.archiveId,cid,actor,now+2000).status,"REVIEW");
 }
 const conflict=inv([...before,marker]);
 assert.equal(prepare(conflict,f.e,"season",actor,now).status,"REVIEW");
});
