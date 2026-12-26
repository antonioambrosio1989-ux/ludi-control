import test from "node:test";
import assert from "node:assert/strict";
import {registerHooks} from "node:module";
import {createHash} from "node:crypto";
registerHooks({resolve(s,c,n){if(s.startsWith("@/src/"))return n(new URL("../"+s.slice(2)+".ts",import.meta.url).href,c);if(/IndividualDeletion(?:Tombstone|RegistryPlan|OperationalPlan|SportingReferences|VotingReferences)\.ts$/.test(c.parentURL??"")&&s.startsWith(".")&&!s.endsWith(".ts"))return n(s+".ts",c);return n(s,c);}});
const {planIndividualDeletionOperations:plan,M04D3_OPERATIONAL_COLLECTIONS:coverage}=await import("../src/services/player/IndividualDeletionOperationalPlan.ts");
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

function transfer(f,o,sid="now"){
 const r=f.I.seasonPlayers.find(r=>r.id==="roster-"+sid);
 const t={id:"transfer-"+sid,seasonId:sid,competitionId:cid,playerId:pid,fromTeamId:"old",toTeamId:"team",effectiveDate:"2026-10-01"};
 Object.assign(r.data,{initialTeamId:"old",transferHistory:[t]});
 o.documents.push(doc("seasonTransfers/"+t.id,{...t,seasonPlayerId:r.id}));
 return o.documents.at(-1).data;
}
test("trasferimento coerente archiviato con before-image; nessun mutamento input",()=>{
 const f=fixture(false),o=operational();transfer(f,o);const before=JSON.stringify(o);
 const r=run(f,o);assert.equal(r.status,"PARTIAL_PLAN",JSON.stringify(r.review));assert.equal(r.changes.length,5);
 const c=r.changes.find(c=>c.path.startsWith("seasonTransfers/"));assert.equal(c.after,null);assert.equal(c.before.playerId,pid);assert.equal(JSON.stringify(o),before);
});
test("trasferimenti mancanti, orfani, discordanti, campi ignoti e altra competizione bloccano",()=>{
 for(const bad of [(f,o,t)=>o.documents.pop(),(f,o,t)=>delete f.I.seasonPlayers[0].data.transferHistory,(f,o,t)=>t.toTeamId="wrong",(f,o,t)=>t.extra=pid,(f,o,t)=>t.competitionId="other"]){
   const f=fixture(false),o=operational(),t=transfer(f,o);bad(f,o,t);assertReview(f,o);
 }
});
test("B2 conserva trasferimento storico; B3 archivia solo catena storica verificata",()=>{
 const f=fixture(),o=operational("past");transfer(f,o,"past");
 let r=run(f,o);assert.equal(r.status,"PARTIAL_PLAN",JSON.stringify(r.review));assert.equal(r.changes.length,0);
 const b=fixture(true,false),w=operational("past");transfer(b,w,"past");r=run(b,w,"definitive");
 assert.equal(r.status,"PARTIAL_PLAN",JSON.stringify(r.review));assert.equal(r.changes.length,5);
});
function discipline(o){
 const rec={id:"now-"+pid,seasonId:"now",playerId:pid,playerName:"Mario Rossi",teamId:"team",teamName:"Team",seasonYellowCards:3,currentYellowCycle:0,directRedCards:1,activeSuspensionIds:[],processedSourceMatchIds:["fixture-now"]};
 const sus={id:"susp",seasonId:"now",playerId:pid,playerName:"Mario Rossi",teamId:"team",teamName:"Team",reason:"directRed",status:"completed",totalMatches:1,servedMatches:1,remainingMatches:0,sourceMatchId:"fixture-now",servedMatchIds:["served-now"]};
 const comm={id:"comm",seasonId:"now",status:"published",judgeSanctions:[],directRedSanctions:[{id:"susp",playerId:pid,playerName:"Mario Rossi",teamName:"Team",teamId:"team",suspensionMatches:1}],accumulationSanctions:[],warnings:[]};
 o.documents.push(doc("matches/served-now",{seasonId:"now",status:"played",homeTeamId:"team",awayTeamId:"other"}),doc("disciplinaryRecords/"+rec.id,rec),doc("disciplinarySuspensions/susp",sus),doc("officialCommunications/comm",comm));return {rec,sus,comm};
}
test("documenti disciplinari conclusi mantenuti letteralmente",()=>{
 const f=fixture(false),o=operational();discipline(o);const before=JSON.stringify(o);
 const r=run(f,o);assert.equal(r.status,"PARTIAL_PLAN",JSON.stringify(r.review));assert.equal(r.entries.filter(e=>e.action==="PRESERVE_SPORTING_RECORD").length,3);assert.equal(r.changes.length,4);assert.equal(JSON.stringify(o),before);assert.equal(r.retainedSportingReferencesRequireReaderVerification,true);
});
test("squalifica aperta, ciclo, conteggi, comunicato in bozza o riferimento ignoto: revisione, nessuna modifica",()=>{
 for(const bad of [d=>d.sus.status="active",d=>d.rec.currentYellowCycle=1,d=>d.sus.remainingMatches=1,d=>d.comm.status="draft",d=>d.comm.directRedSanctions[0].id="missing",d=>d.sus.unexpected=pid,d=>d.comm.directRedSanctions[0].unexpected=pid]){
  const o=operational(),d=discipline(o);bad(d);assertReview(fixture(false),o);
 }
});
function quiz(o){
 const week={status:"closed",startsAt:"2026-10-01T10:00:00Z",endsAt:"2026-10-08T10:00:00Z"};
 const q={id:"q1",kind:"multiple_choice",challengeType:"stats_challenge",questionFamily:"goals",prompt:"Chi ha segnato?",answers:["Mario Rossi","Altro"],correctAnswerIndex:0,points:100,explanation:"Due gol",fingerprint:"goals-01",sourceSnapshot:{competitionIds:[cid],seasonIds:["now"],playerIds:[pid,"other"],teamIds:["team"],facts:{goals:2}}};
 o.observedAtMs=Date.parse("2026-10-10T00:00:00Z");
 o.documents.push(doc("gamesQuizWeeks/week",week),doc("gamesQuizWeeks/week/questions/q1",q));return {week,q};
}
test("quiz concluso: fonti anonimizzate, domanda e risposte identiche",()=>{
 const o=operational(),{q}=quiz(o),r=run(fixture(false),o);assert.equal(r.status,"PARTIAL_PLAN",JSON.stringify(r.review));
 const c=r.changes.find(c=>c.path.endsWith("/questions/q1"));assert.match(c.after.sourceSnapshot.playerIds[0],/^archived-quiz-source-/);
 assert.deepEqual({...c.after,sourceSnapshot:q.sourceSnapshot},q);assert.equal(c.after.sourceSnapshot.playerIds[1],"other");
});
test("quiz aperto, data non verificata, multi-competizione o riferimento sconosciuto: revisione",()=>{
 for(const bad of [(o,d)=>d.week.status="published",(o,d)=>delete o.observedAtMs,(o,d)=>d.q.sourceSnapshot.competitionIds.push("other"),(o,d)=>d.q.sourceSnapshot.facts.unknown=pid]){
  const o=operational(),d=quiz(o);bad(o,d);assertReview(fixture(false),o);
 }
});
test("votazioni e fantasy ancora non risolti bloccano il piano",()=>{
 for(const root of ["gamesVotingPolls","gamesBuildXiSubmissions","fantasyPlayers","fantasyTeams"]){
  const o=operational();o.documents.push(doc(root+"/ref",{seasonId:"now",playerId:pid,status:"closed"}));assertReview(fixture(false),o);
 }
});
