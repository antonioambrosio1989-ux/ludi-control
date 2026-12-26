import test from "node:test";
import assert from "node:assert/strict";
import {registerHooks} from "node:module";
import {createHash} from "node:crypto";
registerHooks({resolve(s,c,n){if(s.startsWith("@/src/"))return n(new URL("../"+s.slice(2)+".ts",import.meta.url).href,c);if(/IndividualDeletion(?:Tombstone|RegistryPlan|OperationalPlan|SportingReferences|VotingReferences|UnifiedPlan|Projection)\.ts$/.test(c.parentURL??"")&&s.startsWith(".")&&!s.endsWith(".ts"))return n(s+".ts",c);return n(s,c);}});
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
test("B1 combina registro, tabellino, versione e riferimenti operativi, mantenendo contatori e originali",()=>{
 const f=fixture(false),o=operational();report(o);
 const before=JSON.stringify({f,o}),res=run(f,o);
 assert.equal(res.status,"PLAN_READY_LOCAL",JSON.stringify(res.review));
 assert.equal(res.classification,"B1");assert.equal(res.reports.length,2);
 assert.equal(res.reports[0].temporaryId,res.reports[1].temporaryId);
 assert.equal(res.changes.find(c=>c.path==="players/"+pid).after,null);
 const p=res.changes.find(c=>c.path==="matchReports/fixture-now"),v=res.changes.find(c=>c.path==="matchReports/fixture-now/versions/1"),tmp=res.reports[0].temporaryId;
 assert.equal(p.after.data.performances[tmp].vote,7.5);assert.equal(p.after.data.performances[tmp].yellowCards,1);
 assert.equal(p.after.data.goals[0].scorerPlayerId,tmp);assert.equal(p.after.data.goals[1].assistPlayerId,tmp);
 assert.deepEqual(v.after.data,p.after.data);assert.equal(v.after.status,undefined);
 assert.equal(p.before.data.performances[pid].vote,7.5);assert.equal(JSON.stringify({f,o}),before);
 assert.equal(res.productionWriteAuthorized,false);assert.equal(res.deletionAuthorized,false);
 assert.equal(res.digest,run(f,o).digest);p.before.data.homeScore=999;assert.equal(at(o,p.path).data.homeScore,2);
});
test("B2 modifica solo stagione corrente; storico, profilo e chiavi storiche restano",()=>{
 const f=fixture(true),o=operational(),old=operational("past");report(o);report(old,"past");o.documents.push(...old.documents);
 const res=run(f,o);assert.equal(res.status,"PLAN_READY_LOCAL",JSON.stringify(res.review));assert.equal(res.classification,"B2");
 assert.ok(!res.changes.some(c=>c.path.includes("past")||c.path==="players/"+pid||c.path==="historicalPlayerSeasonStats/history"));
 assert.ok(res.retained.some(c=>c.path==="matchReports/fixture-past"));assert.ok(res.retained.some(c=>c.path==="seasonPlayers/roster-past"));
});
test("B3 elimina identita storica solo dopo assenza della partecipazione corrente",()=>{
 const f=fixture(true,false),o=operational("past");report(o,"past");
 const res=run(f,o,"definitive");assert.equal(res.status,"PLAN_READY_LOCAL",JSON.stringify(res.review));assert.equal(res.classification,"B3");
 assert.equal(res.changes.find(c=>c.path==="players/"+pid).after,null);assert.equal(res.changes.find(c=>c.path==="historicalPlayerSeasonStats/history").after,null);
 assert.equal(res.reports.length,2);
});
test("versioni, pubblicazione concorrente e nome/ruolo incoerenti bloccano l'intero piano",()=>{
 for(const bad of [
 (f,o)=>o.documents.splice(o.documents.findIndex(r=>r.path==="matchReports/fixture-now/versions/1"),1),
 (f,o)=>at(o,"matchReports/fixture-now/versions/1").version=2,
 (f,o)=>at(o,"matchReports/fixture-now/versions/1").data.homeScore=3,
 (f,o)=>at(o,"matchReports/fixture-now").data.performances[pid].teamId="away",
 (f,o)=>at(o,"matchReports/fixture-now").data.performances[pid].role="Portiere",
 (f,o)=>o.documents.push(doc("matchPublicationJobs/regular_fixture-now",{matchId:"fixture-now",seasonId:"now",version:1,status:"pending"})),
 (f,o)=>o.documents.push(doc("matchPublicationLocks/now",{expiresAtMs:5000})),
 (f,o)=>f.e.profile.name="Wrong Name",
 (f,o)=>at(o,"matchReports/fixture-now/versions/1").unrecognized=pid
 ]){const f=fixture(false),o=operational();report(o);bad(f,o);const r=assertReview(f,o);assert.equal(r.digest,null);assert.deepEqual(r.reports,[]);}
});
test("copertura, collisioni, alias non registrati, payload nativi o non scansionabili sono bloccanti",()=>{
 for(const bad of [
 (f,o)=>o.coveredCollections=o.coveredCollections.filter(x=>x!=="versions"),
 (f,o)=>o.documents.push(doc("misc/opaque",{ref:"roster-now"})),
 (f,o)=>f.I.players[1].data.unexpected=pid,
 (f,o)=>f.I.players[1].data.unexpected="roster-now",
 (f,o)=>o.documents.push(doc("matches/fixture-now",{})),
 (f,o)=>o.documents.push(doc("misc/native",{ts:new Date()}))
 ]){const f=fixture(false),o=operational();report(o);bad(f,o);assertReview(f,o);}
});
test("digest lega anche dati non modificati; nessuna produzione autorizzata",()=>{
 const f=fixture(false),o=operational();report(o);
 const a=run(f,o);assert.equal(a.status,"PLAN_READY_LOCAL",JSON.stringify(a.review));
 o.documents.push(doc("misc/unrelated",{value:1}));
 const b=run(f,o);assert.equal(b.status,"PLAN_READY_LOCAL",JSON.stringify(b.review));assert.notEqual(a.digest,b.digest);
});
test("premi e appartenenza a rosa attiva continuano a impedire la proposta",()=>{
 const f=fixture(false),o=operational();report(o);
 f.e.memberships[0].rosterActive=true;
 const r=run(f,o);assert.equal(r.status,"BLOCKED");assert.deepEqual(r.changes,[]);assert.equal(r.digest,null);
});
test("trasferimento riconciliato usa squadra alla data della gara; la stessa data senza orario certo richiede revisione",()=>{
 const f=fixture(false),o=operational();report(o);
 const reg=f.I.seasonPlayers[0],t={id:"transfer-now",seasonId:"now",competitionId:cid,playerId:pid,fromTeamId:"old",toTeamId:"team",effectiveDate:"2026-10-01"};
 Object.assign(reg.data,{initialTeamId:"old",transferHistory:[t]});
 o.documents.push(doc("seasonTransfers/"+t.id,{...t,seasonPlayerId:reg.id}));
 const r=run(f,o);assert.equal(r.status,"PLAN_READY_LOCAL",JSON.stringify(r.review));assert.equal(r.changes.find(c=>c.path==="seasonTransfers/transfer-now").after,null);
 at(o,"matches/fixture-now").date=t.effectiveDate;assertReview(f,o);
});
test("fase finale chiusa: stesso motore con ambito separato e ID distinti",()=>{
 const f=fixture(false),o=operational();report(o);
 f.I.seasons[0].data.finalStageClosed=true;
 f.I.finalStagePlayers.push(row("final-roster",{seasonId:"now",playerId:pid,teamId:"team",role:"Attaccante"}));
 f.e.memberships.push({...f.e.memberships[0],phase:"finalStage"});
 const m=structuredClone(at(o,"matches/fixture-now")),r=structuredClone(at(o,"matchReports/fixture-now")),v=structuredClone(at(o,"matchReports/fixture-now/versions/1"));
 for(const x of [r,v]){x.matchId="final-match";x.data.matchId="final-match";}
 o.documents.push(doc("finalStageMatches/final-match",m),doc("finalStageMatchReports/final-match",r),doc("finalStageMatchReports/final-match/versions/1",v));
 const res=run(f,o);assert.equal(res.status,"PLAN_READY_LOCAL",JSON.stringify(res.review));assert.equal(res.reports.length,4);assert.equal(new Set(res.reports.map(x=>x.temporaryId)).size,2);
});
test("MVP protetto anche senza riconoscimento nell'evidenza, nessun piano parziale",()=>{
 const f=fixture(false),o=operational();report(o);
 for(const p of ["matchReports/fixture-now","matchReports/fixture-now/versions/1"])at(o,p).data.mvpPlayerId=pid;
 const r=assertReview(f,o);assert.ok(r.review.some(x=>x.reason==="D1_AWARD"));
});
