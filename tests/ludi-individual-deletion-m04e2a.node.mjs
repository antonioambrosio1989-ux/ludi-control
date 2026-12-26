import test from "node:test";
import assert from "node:assert/strict";
import {registerHooks} from "node:module";
import {createHash} from "node:crypto";
registerHooks({resolve(s,c,n){if(s.startsWith("@/src/"))return n(new URL("../"+s.slice(2)+".ts",import.meta.url).href,c);if(/IndividualDeletion(?:Tombstone|FirestoreCodec|Tombstone|RegistryPlan|OperationalPlan|SportingReferences|VotingReferences|UnifiedPlan|Projection|ArchiveProtocol)\.ts$/.test(c.parentURL??"")&&s.startsWith(".")&&!s.endsWith(".ts"))return n(s+".ts",c);return n(s,c);}});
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

const {prepareIndividualDeletionLocal:prepare,proposeIndividualDeletionCommitLocal:commit,prepareIndividualRestoreLocal:prepareRestore,proposeIndividualRestoreCommitLocal:restore,summarizeIndividualArchiveLocal:summary}=await import("../src/services/player/IndividualDeletionArchiveProtocol.ts");
function input(f=fixture(false),o=operational(),mode="season"){report(o);return {evidence:f.e,registry:f.I,snapshot:o,mode};}
const actor="admin-a",now=1000000;
const confirm=(intent,word="ELIMINA",time=now+1000,uid=actor)=>({actorId:uid,digest:intent.digest,confirmation:word,nowMs:time});
function prepared(i){const r=prepare(i,actor,now);assert.equal(r.status,"PREPARED_LOCAL",JSON.stringify(r));return r.intent;}
function committed(i){const intent=prepared(i),r=commit(i,intent,confirm(intent),null);assert.equal(r.status,"COMMIT_PLAN_LOCAL",JSON.stringify(r));return {intent,r};}
function apply(i,changes){
 const next=structuredClone(i);
 for(const c of changes){
  const [root,id]=c.path.split("/");
  if(Object.hasOwn(next.registry,root)){
   const list=next.registry[root],idx=list.findIndex(x=>x.id===id);
   if(c.after===null){assert.ok(idx>=0);list.splice(idx,1);}
   else if(idx>=0)list[idx].data=structuredClone(c.after);
   else list.push({id,data:structuredClone(c.after)});
  }else{
   const list=next.snapshot.documents,idx=list.findIndex(x=>x.path===c.path);
   if(c.after===null){assert.ok(idx>=0);list.splice(idx,1);}
   else if(idx>=0)list[idx].data=structuredClone(c.after);
   else list.push({path:c.path,data:structuredClone(c.after)});
  }
 }
 return next;
}

const {decodeIndividualFirestoreDocument:decode,encodeIndividualFirestoreFields:encode,fingerprintIndividualFirestoreInventory:fingerprint,projectIndividualFirestoreChanges:project,M04E2A_NATIVE_TAG:tag}=await import("../src/services/player/IndividualDeletionFirestoreCodec.ts");
const scope={projectId:"demo-ludi-m04",databaseId:"(default)"};
const prefix="projects/"+scope.projectId+"/databases/"+scope.databaseId+"/documents/";
const t0="2026-12-24T00:00:00.000000001Z",t1="2026-12-24T00:00:00.000000002Z";
const raw=(path,fields={},updateTime=t1)=>({name:prefix+path,fields,createTime:t0,updateTime});
const decoded=(path,fields={},updateTime=t1)=>decode(raw(path,fields,updateTime),scope);
const review=(docs,changes,kind="archive",digest=fingerprint(scope,docs))=>{
 const r=project(scope,docs,changes,kind,digest);assert.equal(r.status,"REVIEW",JSON.stringify(r));assert.deepEqual(r.writes,[]);assert.deepEqual(r.originals,[]);return r;
};
const types={
 name:{stringValue:"Mario Rossi"},empty:{nullValue:null},confirmed:{booleanValue:false},goals:{integerValue:"4"},vote:{doubleValue:7.5},
 integerDouble:{doubleValue:7},big:{integerValue:"9223372036854775807"},negativeBig:{integerValue:"-9223372036854775808"},
 bigDouble:{doubleValue:9007199254740992},publishedAt:{timestampValue:"2026-12-24T00:00:00.123456789Z"},
 ref:{referenceValue:prefix+"players/player1"},bytes:{bytesValue:"AAEC/w=="},geo:{geoPointValue:{latitude:40.8,longitude:14.5}},
 nan:{doubleValue:"NaN"},inf:{doubleValue:"Infinity"},minusInf:{doubleValue:"-Infinity"},
 nested:{mapValue:{fields:{arr:{arrayValue:{values:[{integerValue:"2"},{doubleValue:2},{timestampValue:t0},{mapValue:{fields:{}}}]}}}}}
};
test("roundtrip tipi REST: 64 bit, double integrale, timestamp nanosecondi, ref, bytes e coordinate",()=>{
 const d=decoded("matchReports/m1",types);
 assert.equal(d.data.vote,7.5); assert.equal(d.data.goals,4);assert.deepEqual(d.data.integerDouble,{[tag]:"double",value:7});
 assert.equal(d.data.big.value,"9223372036854775807");assert.equal(d.data.ref.value,prefix+"players/player1");
 assert.deepEqual(encode(d.data),types);
 assert.equal(d.updateTime,t1);assert.equal(d.createTime,t0);
 const updated=decode(raw("matchReports/m1",encode(d.data)),scope);
 assert.deepEqual(updated,d);
});
test("timestamp equivalente, mappe vuote e array vuoti hanno forma canonica",()=>{
 const a=decoded("players/one",{time:{timestampValue:"2026-12-24T00:00:00Z"},emptyMap:{mapValue:{}},emptyArr:{arrayValue:{}}});
 assert.deepEqual(encode(a.data),{time:{timestampValue:"2026-12-24T00:00:00.000000000Z"},emptyMap:{mapValue:{fields:{}}},emptyArr:{arrayValue:{values:[]}}});
});
test("tipi sconosciuti, ambigui e marker riservato non accettati",()=>{
 const invalid=[
 {integerValue:4},{integerValue:"9223372036854775808"},{integerValue:"-9223372036854775809"},{integerValue:"04"},{integerValue:"-0"},
 {doubleValue:-0},{doubleValue:NaN},{doubleValue:"7"},{timestampValue:"2026-02-30T00:00:00Z"},
 {timestampValue:"2026-12-24T00:00:00.1234567890Z"},{referenceValue:prefix+"players"},{bytesValue:"AAEC/w"},{geoPointValue:{latitude:91}},
 {nullValue:"null"},{integerValue:"7",stringValue:"7"},{unknownValue:3},{mapValue:{fields:{[tag]:{stringValue:"timestamp"}}}},
 {arrayValue:{values:[{arrayValue:{values:[]}}]}}
 ];
 for(const bad of invalid)assert.throws(()=>decoded("players/one",{bad}),undefined,JSON.stringify(bad));
 assert.throws(()=>decoded("players/one",{[tag]:{stringValue:"timestamp"}}));
 assert.throws(()=>encode({bad:{[tag]:"int64",value:"5"}}));
});
test("versione e ambito documento stretti, fingerprint legato a database, path, contenuto e nanos",()=>{
 const d=decoded("players/one",types),b=decoded("players/one",types,"2026-12-24T00:00:00.000000003Z");
 assert.notEqual(d.fingerprint,b.fingerprint);assert.notEqual(fingerprint(scope,[d]),fingerprint(scope,[b]));
 assert.throws(()=>decode({...raw("players/one",types),name:"projects/foreign/databases/(default)/documents/players/one"},scope));
 assert.throws(()=>decode(raw("players/one",types,"2026-12-23T00:00:00Z"),scope));
 assert.throws(()=>decode({...raw("players/one",types),updateTime:undefined},scope));
 assert.throws(()=>fingerprint({...scope,projectId:"other"},[d]));
 assert.throws(()=>fingerprint(scope,[d,d]));
});
test("proiezione tabellino conserva tipi e versione, backup esatto e proposta senza scritture",()=>{
 const d=decoded("matchReports/m1",types),after={...d.data,name:"Mario Rossi (provvisorio)"};
 const r=project(scope,[d],[{path:d.path,before:d.data,after}],"archive",fingerprint(scope,[d]));
 assert.equal(r.status,"TYPED_PLAN_LOCAL",JSON.stringify(r));assert.equal(r.productionWriteAuthorized,false);
 assert.deepEqual(r.writes[0],{update:{name:prefix+d.path,fields:{...types,name:{stringValue:after.name}}},currentDocument:{updateTime:t1}});
 assert.deepEqual(r.originals[0].before.fields,types);
 assert.deepEqual(r.originals[0].after.fields,r.writes[0].update.fields);
 r.originals[0].before.fields.name.stringValue="edited";assert.equal(d.data.name,"Mario Rossi");
});
test("cancellazione e ripristino di profilo assente, precondizioni esplicite",()=>{
 const d=decoded("players/one",types);
 const del=project(scope,[d],[{path:d.path,before:d.data,after:null}],"archive",fingerprint(scope,[d]));
 assert.equal(del.status,"TYPED_PLAN_LOCAL");assert.deepEqual(del.writes[0],{delete:prefix+d.path,currentDocument:{updateTime:t1}});
 const restored=project(scope,[],[{path:d.path,before:null,after:d.data}],"restore",fingerprint(scope,[]));
 assert.equal(restored.status,"TYPED_PLAN_LOCAL");assert.deepEqual(restored.writes[0],{update:{name:prefix+d.path,fields:types},currentDocument:{exists:false}});
 review([], [{path:d.path,before:null,after:d.data}]);
 review([d],[{path:d.path,before:null,after:d.data}],"restore");
});
test("versione modificata a contenuto uguale, documenti nuovi, o prima immagine differente bloccano",()=>{
 const a=decoded("players/one",types),b=decoded("players/one",types,"2026-12-24T00:00:00.000000003Z"),changes=[{path:a.path,before:a.data,after:null}],expected=fingerprint(scope,[a]);
 review([b],changes,"archive",expected);
 review([a,decoded("misc/new")],changes,"archive",expected);
 review([a],[{...changes[0],before:{...a.data,goals:9}}]);
 review([a],[changes[0],changes[0]]);
 const corrupted=structuredClone(a);corrupted.data.goals=9;
 const r=project(scope,[corrupted],changes,"archive",expected);assert.equal(r.status,"REVIEW");assert.deepEqual(r.writes,[]);
});
test("un errore nell'ultimo documento non restituisce una precedente scrittura parziale",()=>{
 const a=decoded("players/one",types),b=decoded("players/two",types),docs=[a,b];
 review(docs,[{path:a.path,before:a.data,after:null},{path:b.path,before:b.data,after:{...b.data,x:{[tag]:"unknown",value:4}}}]);
 assert.equal(fingerprint(scope,docs),fingerprint(scope,[b,a]));
});

test("integrazione M04D4/E1: timestamp nativo trasferito con la prestazione e ripristino tipizzato esatto",()=>{
 const i=input(),reportPath="matchReports/fixture-now",current=at(i.snapshot,reportPath),version=at(i.snapshot,reportPath+"/versions/1");
 const ts=decoded("misc/value",{ts:{timestampValue:t1}}).data.ts;
 current.data.performances[pid].auditTime=ts;version.data.performances[pid].auditTime=structuredClone(ts);
 i.registry.playerPrivateProfiles[0].data.createdAt=structuredClone(ts);
 const docsFor=(x,time=t1)=>{
  const rows=[];
  for(const [root,items] of Object.entries(x.registry))for(const r of items)rows.push(decoded(["teamEntries","withdrawalRegistrations"].includes(root)?r.id:root+"/"+r.id,encode(r.data),time));
  for(const r of x.snapshot.documents)rows.push(decoded(r.path,encode(r.data),time));
  return rows;
 };
 const beforeDocs=docsFor(i),{r}=committed(i);
 const typed=project(scope,beforeDocs,r.changes,"archive",fingerprint(scope,beforeDocs));
 assert.equal(typed.status,"TYPED_PLAN_LOCAL",JSON.stringify(typed));
 const rr=typed.writes.find(w=>w.update?.name===prefix+reportPath);
 const perfs=rr.update.fields.data.mapValue.fields.performances.mapValue.fields;
 const temp=Object.keys(perfs).find(k=>k!=="teammate");
 assert.notEqual(temp,pid);assert.deepEqual(perfs[temp].mapValue.fields.auditTime,{timestampValue:t1});
 const post=apply(i,r.changes),postDocs=docsFor(post,"2026-12-24T00:00:00.000000003Z");
 const prep=prepareRestore(post,r.archive,cid,actor,now+2000);
 assert.equal(prep.status,"RESTORE_PREPARED_LOCAL");
 const back=restore(post,r.archive,prep.intent,confirm(prep.intent,"RIPRISTINA",now+3000));
 assert.equal(back.status,"RESTORE_COMMIT_PLAN_LOCAL");
 const restoreTyped=project(scope,postDocs,back.changes,"restore",fingerprint(scope,postDocs));
 assert.equal(restoreTyped.status,"TYPED_PLAN_LOCAL",JSON.stringify(restoreTyped));
 for(const write of restoreTyped.writes){
  if(write.delete){assert.equal(write.delete,prefix+"playerMergeTombstones/"+pid);assert.ok(write.currentDocument.updateTime);continue;}
  const original=beforeDocs.find(d=>prefix+d.path===write.update.name);
  assert.deepEqual(write.update.fields,encode(original.data));
 }
});
