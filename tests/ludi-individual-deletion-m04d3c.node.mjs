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


const {buildBestOfMonthFinalDecision}=await import("../src/services/games/voting/BestOfMonthDecisionRules.ts");
const keys=["player_of_the_month","goal_of_the_month","save_of_the_month"];
function monthly(o){
 const awards={},decisions={},open=1000,close=2000;
 o.observedAtMs=4000;
 for(const k of keys){
  const candidates=[{id:"option-m",playerId:pid,label:"Mario Rossi"},{id:"option-w",playerId:"winner",label:"Vincitore"}];
  awards[k]={key:k,title:k,candidates};
  decisions[k]={...buildBestOfMonthFinalDecision({awardKey:k,candidates,ranked:[{id:"option-w",votes:2},{id:"option-m",votes:1}],refereeCandidateId:"option-m",organizer1CandidateId:"option-w",organizer2CandidateId:"option-w"}),winnerPlayerId:"winner",status:"finalized",finalizedAtMs:3000};
  for(let i=0;i<3;i++)o.documents.push(doc("gamesBuildXiSubmissions/"+k+"-"+i,{votingId:"monthly",gameId:"game",userId:"user-"+i,type:"best_of_the_month",awardKey:k,optionId:i===0?"option-m":"option-w",locked:true}));
 }
 const poll={gameId:"game",seasonId:"now",competitionId:cid,competitionIds:[cid],status:"closed",type:"best_of_the_month",bestOfMonth:{opensAtMs:open,closesAtMs:close,awards},bestOfMonthDecisions:decisions};
 o.documents.push(doc("gamesVotingPolls/monthly",poll));return poll;
}
test("POTM concluso: candidato non vincitore e voti preservati, anche optionId diverso dal playerId",()=>{
 const f=fixture(false),o=operational(),poll=monthly(o),before=JSON.stringify(o),r=run(f,o);
 assert.equal(r.status,"PARTIAL_PLAN",JSON.stringify(r.review));assert.equal(r.entries.filter(e=>e.action==="PRESERVE_VOTING_RECORD").length,10);assert.equal(r.changes.length,4);assert.equal(JSON.stringify(o),before);
});
test("POTM aperto, conteggio discordante, premio pendente, manutenzione, voti duplicati e campo ignoto non autorizzano",()=>{
 for(const bad of [(o,p)=>p.status="published",(o,p)=>delete p.bestOfMonthDecisions.save_of_the_month,(o,p)=>p.bestOfMonthMaintenanceOperation="reset",(o,p)=>o.documents.splice(o.documents.findIndex(r=>r.path==="gamesBuildXiSubmissions/player_of_the_month-1"),1),(o,p)=>o.documents.push(doc("gamesBuildXiSubmissions/duplicate",o.documents.find(r=>r.path.startsWith("gamesBuildXiSubmissions/")).data)),(o,p)=>p.unexpected=pid,(o,p)=>p.competitionIds.push("other")]){
 const o=operational(),p=monthly(o);bad(o,p);assertReview(fixture(false),o);
 }
});
test("POTM vincitore protetto anche con evidenza premi incompleta",()=>{
 const o=operational(),p=monthly(o),k=keys[0];
 p.bestOfMonthDecisions[k]={...buildBestOfMonthFinalDecision({awardKey:k,candidates:p.bestOfMonth.awards[k].candidates,ranked:[{id:"option-w",votes:2},{id:"option-m",votes:1}],refereeCandidateId:"option-m",organizer1CandidateId:"option-m",organizer2CandidateId:"option-m"}),winnerPlayerId:pid,status:"finalized",finalizedAtMs:3000};
 const r=assertReview(fixture(false),o);assert.ok(r.review.some(x=>x.reason==="D3C_PROTECTED_AWARD_WINNER"));
});
function xi(o){
 const candidates=[],lineup={goalkeeperId:"gk-0",defenderIds:["def-0","def-1","def-2"],midfielderIds:["mid-0","mid-1","mid-2","mid-3"],forwardIds:["fwd-0","fwd-1","fwd-2"]};
 for(const [role,prefix,count] of [["goalkeeper","gk",1],["defender","def",3],["midfielder","mid",4],["forward","fwd",3]]){
  for(let i=0;i<count;i++)candidates.push({playerId:prefix+"-"+i,seasonPlayerId:"sp-"+prefix+"-"+i,teamId:"team",playerName:prefix+" "+i,teamName:"Team",originalRole:role,buildXiRole:role,appearances:1,availableTeamMatches:1,appearanceRate:1});
 }
 candidates.push({...candidates.at(-1),playerId:pid,seasonPlayerId:"roster-now",playerName:"Mario Rossi"});
 const poll={gameId:"game",competitionId:cid,seasonId:"now",status:"closed",type:"build_xi",candidateCount:candidates.length,eligibilityRate:0.6,candidates};
 o.documents.push(doc("gamesVotingPolls/xi",poll),doc("gamesBuildXiSubmissions/xi-user",{gameId:"game",competitionId:cid,votingId:"xi",userId:"user",type:"build_xi",lineup,locked:true}));
 return {poll,lineup};
}
test("BUILD XI chiuso con risultato completo: candidato non eletto e riferimenti rosa conservati",()=>{
 const o=operational(),{poll}=xi(o),before=JSON.stringify(o),r=run(fixture(false),o);
 assert.equal(r.status,"PARTIAL_PLAN",JSON.stringify(r.review));assert.equal(r.entries.filter(x=>x.action==="PRESERVE_VOTING_RECORD").length,2);assert.equal(JSON.stringify(o),before);
});
test("BUILD XI eletto, voto incoerente, ex aequo non risolto e alias rosa discordante bloccano",()=>{
 for(const bad of [(o,x)=>x.lineup.forwardIds[2]=pid,(o,x)=>x.lineup.forwardIds[0]="ghost",(o,x)=>{const b=structuredClone(o.documents.at(-1).data);b.userId="other-user";b.lineup.forwardIds[2]=pid;o.documents.push(doc("gamesBuildXiSubmissions/xi-other",b));},(o,x)=>x.poll.candidates.at(-1).seasonPlayerId="wrong"]){
  const o=operational();bad(o,xi(o));assertReview(fixture(false),o);
 }
});
test("Fantasy: codice nominale non collegato non viene ignorato; altra competizione verificata non viene toccata",()=>{
 const o=operational();o.documents.push(doc("fantasySeasons/fantasy",{sportSeasonId:"now",competitionId:cid,status:"active"}),doc("fantasyPlayers/fantasy-player",{fantasySeasonId:"fantasy",playerSeasonCode:"rossi-mario-1990-2026-27"}));
 const r=assertReview(fixture(false),o);assert.ok(r.review.some(x=>x.reason==="D3C_FANTASY_IDENTITY_BRIDGE_REQUIRED"));
 const f=fixture(false);f.I.seasons.push(row("foreign",{competitionId:"other",status:"active",isCurrent:true}));
 at(o,"fantasySeasons/fantasy").sportSeasonId="foreign";at(o,"fantasySeasons/fantasy").competitionId="other";
 const ok=run(f,o);assert.equal(ok.status,"PARTIAL_PLAN",JSON.stringify(ok.review));assert.equal(ok.changes.length,4);
});
test("Inventario Fantasy incompleto o riferimento senza stagione: revisione",()=>{
 const f=fixture(false),o=operational();o.coveredCollections=o.coveredCollections.filter(k=>k!=="fantasyTeamScores");assertReview(f,o);
 const p=operational();p.documents.push(doc("fantasyFormations/unknown",{lineup:{}}));assertReview(f,p);
});

test("scheda con opzione opaca orfana: non basta cercare il playerId",()=>{
 const o=operational();o.documents.push(doc("gamesBuildXiSubmissions/orphan",{votingId:"missing",optionId:"opaque",type:"best_of_the_month",locked:true}));const r=assertReview(fixture(false),o);assert.ok(r.review.some(x=>x.reason==="D3C_BALLOT_POLL_MISSING"));
});
