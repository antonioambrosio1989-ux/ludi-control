import test from "node:test";
import assert from "node:assert/strict";
import {registerHooks} from "node:module";
import {createHash} from "node:crypto";
registerHooks({resolve(s,c,n){if(s.startsWith("@/src/"))return n(new URL("../"+s.slice(2)+".ts",import.meta.url).href,c);if(/IndividualDeletion(?:Tombstone|RegistryPlan|OperationalPlan|SportingReferences|VotingReferences|UnifiedPlan|Projection|ArchiveProtocol)\.ts$/.test(c.parentURL??"")&&s.startsWith(".")&&!s.endsWith(".ts"))return n(s+".ts",c);return n(s,c);}});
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
const normalize=i=>JSON.stringify(Object.entries(i.registry).map(([k,v])=>[k,v.map(x=>JSON.stringify(x)).sort()]).sort())+"|"+JSON.stringify(i.snapshot.documents.map(x=>JSON.stringify(x)).sort());
function ordered(v){if(Array.isArray(v))return v.map(ordered);if(v&&typeof v==="object")return Object.fromEntries(Object.keys(v).sort().map(k=>[k,ordered(v[k])]));return v;}
const normalized=i=>normalize(ordered(i));
function restored(i){
 const p=committed(i),post=apply(i,p.r.changes),rr=prepareRestore(post,p.r.archive,cid,actor,now+2000);
 assert.equal(rr.status,"RESTORE_PREPARED_LOCAL",JSON.stringify(rr));const re=restore(post,p.r.archive,rr.intent,confirm(rr.intent,"RIPRISTINA",now+3000));
 assert.equal(re.status,"RESTORE_COMMIT_PLAN_LOCAL",JSON.stringify(re));return {p,post,rr,re};
}
test("B1 B2 B3: restore reintegra esattamente ogni documento, archivio conserva originali",()=>{
 for(const [f,o,mode,classification] of [[fixture(false),operational(),"season","B1"],[fixture(true),operational(),"season","B2"],[fixture(true,false),operational("past"),"definitive","B3"]]){
  const i={evidence:f.e,registry:f.I,snapshot:o,mode};report(o,classification==="B3"?"past":"now");
  const original=normalized(i),{p,post,re}=restored(i);
  assert.equal(p.r.archive.classification,classification);assert.equal(re.archive.revision,2);assert.equal(re.archive.status,"RESTORED");
  assert.deepEqual(re.archive.changes,p.r.archive.changes);assert.equal(normalized(apply(post,re.changes)),original);assert.equal(normalized(i),original);
  assert.equal(re.productionWriteAuthorized,false);assert.equal(re.restoreAuthorized,false);assert.equal(p.r.requiresAtomicCommit,true);
 }
});
test("conferma esatta, digest, admin, scadenza, ambito e token alterato",()=>{
 const i=input(),p=prepared(i);
 for(const c of [confirm(p,"elimina"),confirm(p,"ELIMINA "),confirm(p,"ELIMINA",now+600000),confirm(p,"ELIMINA",now-1),confirm(p,"ELIMINA",now+1000,"admin-b"),{...confirm(p),digest:"wrong"}])assert.equal(commit(i,p,c,null).status,"REVIEW");
 assert.equal(commit(i,{...p,documentCount:9},confirm(p),null).status,"REVIEW");
 assert.equal(commit({...i,mode:"definitive"},p,confirm(p),null).status,"REVIEW");
});
test("modifica, aggiunta di riferimento, registro incompleto e protezione nuova invalidano il piano",()=>{
 const i=input(),p=prepared(i);
 for(const bad of [
  x=>x.snapshot.documents[0].data.extra=1,
  x=>x.registry.players.reverse().push({id:"new",data:{competitionId:"other"}}),
  x=>x.snapshot.documents.push(doc("misc/new-ref",{playerId:pid})),
  x=>x.snapshot.coveredCollections.pop(),
  x=>x.evidence.memberships[0].rosterActive=true,
  x=>x.evidence.recognitions.push({competitionId:cid,playerId:pid,seasonId:"now",seasonLabel:"now",label:"POTW",source:"weekly",status:"confirmed"})
 ]){const x=structuredClone(i);bad(x);const r=commit(x,p,confirm(p),null);assert.equal(r.status,"REVIEW",JSON.stringify(r));assert.equal(r.changes,undefined);}
});
test("doppia conferma: stesso archivio, nessuna seconda operazione; dopo restore non riesegue",()=>{
 const i=input(),{p,post,re}=restored(i);
 for(const a of [p.r.archive,re.archive]){
  const r=commit(i,p.intent,confirm(p.intent,"ELIMINA",now+700000),a);assert.equal(r.status,"ALREADY_COMMITTED_LOCAL",JSON.stringify(r));assert.deepEqual(r.changes,[]);
 }
 const unrelated=committed(i).r.archive;
 assert.equal(commit(i,p.intent,confirm(p.intent),unrelated).status,"REVIEW");
});
test("restore non sovrascrive tabellino, profilo ricreato, chiave riutilizzata o nuovi riferimenti",()=>{
 const i=input(),{r}=committed(i),post=apply(i,r.changes);
 const p=prepareRestore(post,r.archive,cid,actor,now+2000);assert.equal(p.status,"RESTORE_PREPARED_LOCAL");
 for(const bad of [
  x=>x.snapshot.documents.find(d=>d.path==="matchReports/fixture-now").data.data.homeScore=8,
  x=>x.registry.players.push({id:pid,data:{competitionId:cid,firstName:"Nuovo",lastName:"Nome"}}),
  x=>x.registry.seasonPlayerKeys.push({id:key("now"),data:{playerId:"other"}}),
  x=>x.snapshot.documents.push(doc("misc/new",{any:1}))
 ]){const x=structuredClone(post);bad(x);assert.equal(prepareRestore(x,r.archive,cid,actor,now+2000).status,"REVIEW");assert.equal(restore(x,r.archive,p.intent,confirm(p.intent,"RIPRISTINA",now+3000)).status,"REVIEW");}
});
test("integrita archivio, concorrenza restore e conferma RIPRISTINA",()=>{
 const i=input(),{p,post,rr,re}=restored(i),a=p.r.archive;
 const corrupted=structuredClone(a);corrupted.changes[0].before.extra="tampered";
 assert.equal(prepareRestore(post,corrupted,cid,actor,now+2000).status,"REVIEW");
 assert.equal(prepareRestore(post,a,"other",actor,now+2000).status,"REVIEW");
 for(const c of [confirm(rr.intent,"ELIMINA",now+3000),confirm(rr.intent,"RIPRISTINA",now+3000,"admin-b"),confirm(rr.intent,"RIPRISTINA",now+602000)])assert.equal(restore(post,a,rr.intent,c).status,"REVIEW");
 const retry=restore(post,re.archive,rr.intent,confirm(rr.intent,"RIPRISTINA",now+603000));assert.equal(retry.status,"ALREADY_RESTORED_LOCAL");assert.deepEqual(retry.changes,[]);
 const other=prepareRestore(post,a,cid,actor,now+2000);assert.equal(restore(post,re.archive,other.intent,confirm(other.intent,"RIPRISTINA",now+3000)).status,"REVIEW");
});
test("registro riepiloga senza dati privati, immagini, digest o percorsi; ambito verificato",()=>{
 const i=input(),{r}=committed(i),s=summary(r.archive,cid);
 assert.equal(s.status,"ARCHIVE_SUMMARY_LOCAL");assert.equal(s.documentCount,r.changes.length);
 for(const secret of ["changes","checksum","actorId","beforeInventoryHash","afterInventoryHash","planHash","intentDigest"])assert.equal(Object.hasOwn(s,secret),false);
 assert.equal(summary(r.archive,"other").status,"REVIEW");
});
test("nuovo orario non causa falsa scadenza del piano, ma le prove vengono rivalutate",()=>{
 const i=input(),p=prepared(i);
 const fresh=structuredClone(i);fresh.snapshot.observedAtMs=now+2000;
 assert.equal(commit(fresh,p,confirm(p,"ELIMINA",now+2000),null).status,"COMMIT_PLAN_LOCAL");
});

test("M04E4E1: marcatore globale soltanto B1/B3, archivio e ripristino esatto",()=>{
 for(const [f,o,mode,classification] of [[fixture(false),operational(),"season","B1"],[fixture(true),operational(),"season","B2"],[fixture(true,false),operational("past"),"definitive","B3"]]){
  const i={evidence:f.e,registry:f.I,snapshot:o,mode};report(o,classification==="B3"?"past":"now");
  const {p,post,re}=restored(i),path="playerMergeTombstones/"+pid,change=p.r.changes.find(c=>c.path===path);
  if(classification==="B2"){assert.equal(change,undefined);assert.ok(post.registry.players.some(x=>x.id===pid));}
  else{
   assert.deepEqual(change,{path,before:null,after:{kind:"individual-player-deletion-v1",playerId:pid,competitionId:cid,archiveId:p.r.archive.id}});
   assert.deepEqual(re.changes.find(c=>c.path===path),{path,before:change.after,after:null});
   const altered=structuredClone(post);altered.snapshot.documents.find(d=>d.path===path).data.archiveId="wrong";
   assert.equal(prepareRestore(altered,p.r.archive,cid,actor,now+2000).status,"REVIEW");
  }
 }
});
test("M04E4E1: marcatore preesistente o sottoalbero inatteso bloccano senza sovrascrittura",()=>{
 for(const path of ["playerMergeTombstones/"+pid,"playerMergeTombstones/"+pid+"/details/old"]){
  const i=input();i.snapshot.documents.push(doc(path,{existing:true}));
  assert.equal(prepare(i,actor,now).status,"REVIEW");
 }
 const i=input();i.snapshot.documents.push(doc("playerMergeTombstones/unrelated",{existing:true}));
 const {r}=committed(i);assert.ok(!r.changes.some(c=>c.path==="playerMergeTombstones/unrelated"));
});

const {individualSeasonTombstonePath:seasonMarker,assertIndividualSeasonReferencesAvailable:seasonGuard}=await import("../src/services/player/IndividualDeletionTombstone.ts");
test("M04E4E2: B2 marcatore solo stagionale, ripristino esatto e guard senza effetti sulle altre stagioni",async()=>{
 const i=input(fixture(true)),{p,post,re}=restored(i),path=seasonMarker("now",pid),c=p.r.changes.find(x=>x.path===path);
 assert.deepEqual(c,{path,before:null,after:{kind:"individual-player-season-deletion-v1",playerId:pid,competitionId:cid,seasonId:"now",archiveId:p.r.archive.id}});
 assert.ok(!p.r.changes.some(x=>x.path==="players/"+pid||x.path==="playerMergeTombstones/"+pid));
 assert.deepEqual(re.changes.find(x=>x.path===path),{path,before:c.after,after:null});
 const has=async p=>post.snapshot.documents.some(d=>d.path===p);
 await assert.rejects(seasonGuard(has,"now",[pid]),/INDIVIDUAL_SEASON_ARCHIVED/);
 await seasonGuard(has,"past",[pid]);await seasonGuard(has,"now",["other"]);
 await assert.rejects(seasonGuard(async()=>{throw Error("READ_FAILED");},"now",[pid]),/READ_FAILED/);
 await assert.rejects(seasonGuard(async()=>undefined,"now",[pid]),/INDIVIDUAL_SEASON_ARCHIVED/);
 const reads=[];await seasonGuard(async p=>{reads.push(p);return false;},"past",[pid,pid]);assert.deepEqual(reads,[seasonMarker("past",pid)]);
});
test("M04E4E2: B3 dopo B2 non elimina il marcatore stagionale e preserva l'archivio precedente",()=>{
 const f=fixture(true),o=operational(),past=operational("past");report(past,"past");o.documents.push(...past.documents);
 const i=input(f,o),{r}=committed(i),post=apply(i,r.changes);
 post.evidence=fixture(true,false).e;post.mode="definitive";
 const b3=committed(post).r;
 assert.equal(b3.archive.classification,"B3");
 assert.ok(!b3.changes.some(x=>x.path===seasonMarker("now",pid)));
 const gone=apply(post,b3.changes);
 assert.equal(prepareRestore(gone,r.archive,cid,actor,now+2000).status,"REVIEW");
});
