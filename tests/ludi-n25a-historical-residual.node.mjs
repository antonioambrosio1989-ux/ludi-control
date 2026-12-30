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
function cutolo(){
 const i=input(),p="matchReports/fixture-now",mid="fixture-now",r=at(i.snapshot,p);
 // v1 contains superseded real-looking events; v2/v3 orphan empty rows; v4 absent.
 const old=structuredClone(r.data);
 const clean={...old,homePresentPlayerIds:["teammate"],goals:[],performances:{teammate:{playerId:"teammate",goals:1}}};
 const residual={...clean,performances:{...clean.performances,[pid]:{playerId:pid,teamId:"team",status:"rated",vote:null,goals:0,assists:0,yellowCards:0,redCards:0,directRedCards:0}}};
 r.version=4;r.data=structuredClone(clean);
 for(const version of [2,3,4])i.snapshot.documents.push(doc(p+"/versions/"+version,{matchId:mid,seasonId:"now",version,data:structuredClone(version===4?clean:residual)}));
 i.snapshot.documents.push(doc("matchPublicationJobs/regular_"+mid,{matchId:mid,seasonId:"now",version:4,status:"completed"}));
 i.evidence.seasons[0].stats={appearances:0,goals:0,assists:0,yellowCards:0,redCards:0};
 return i;
}
test("N25A: empty residues in v2/v3 only, current v4 and job untouched, original versions archived and restored",()=>{
 const i=cutolo(),before=normalized(i),{p,post,re}=restored(i),base="matchReports/fixture-now";
 const changes=p.r.changes;
 for(const v of [2,3]){
  const c=changes.find(x=>x.path===base+"/versions/"+v);
  assert.ok(c);const expected=structuredClone(c.before);delete expected.data.performances[pid];
  assert.deepEqual(c.after,expected);
 }
 const v1=changes.find(x=>x.path===base+"/versions/1");
 assert.ok(v1.after.data.homePresentPlayerIds.some(x=>x.includes("archived-")));
 assert.equal(Object.values(v1.after.data.performances).find(x=>x.playerId.includes("archived-")).vote,7.5);
 assert.ok(!changes.some(x=>[base,base+"/versions/4","matchPublicationJobs/regular_fixture-now"].includes(x.path)));
 assert.equal(normalized(apply(post,re.changes)),before);assert.equal(normalized(i),before);
});
test("N25A: refuses vote, event, foreign ID, unknown field, duplicate identity, current residual, wrong version, uncompleted job, missing job, lock",()=>{
 const base="matchReports/fixture-now",v=base+"/versions/2",job="matchPublicationJobs/regular_fixture-now";
 const row=x=>at(x.snapshot,v).data.performances[pid];
 for(const alter of [
 x=>row(x).vote=6,
 x=>row(x).yellowCards=1,
 x=>row(x).teamId="away",
 x=>row(x).playerId="other",
 x=>row(x).extra=0,
 x=>at(x.snapshot,v).data.performances.other={...row(x)},
 x=>at(x.snapshot,v).data.goals.push({scorerPlayerId:pid}),
 x=>at(x.snapshot,v).data.mvpPlayerId=pid,
 x=>{at(x.snapshot,base).data=structuredClone(at(x.snapshot,v).data);at(x.snapshot,base+"/versions/4").data=structuredClone(at(x.snapshot,v).data);},
 x=>at(x.snapshot,v).version=4,
 x=>at(x.snapshot,job).status="pending",
 x=>x.snapshot.documents.splice(x.snapshot.documents.findIndex(d=>d.path===job),1),
 x=>at(x.snapshot,base+"/versions/4").data.homeScore=10,
 x=>x.snapshot.documents.push(doc("matchPublicationLocks/now",{expiresAtMs:99999999}))
 ]){
  const i=cutolo();alter(i);assert.equal(prepare(i,actor,now).status,"REVIEW");
 }
});
test("N25B: valid attendance and assist remain on provisional ID; existing deletion workflow works",()=>{
 const i=input(),{p}=restored(i),c=p.r.changes.find(x=>x.path==="matchReports/fixture-now");
 const guest=Object.values(c.after.data.performances).find(x=>x.playerId.includes("archived-"));
 assert.equal(guest.assists,1);assert.equal(guest.vote,7.5);
 assert.equal(guest.goals,1);
});
