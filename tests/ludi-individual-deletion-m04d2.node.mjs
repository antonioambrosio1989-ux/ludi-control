import test from "node:test";
import assert from "node:assert/strict";
import {registerHooks} from "node:module";
import {createHash} from "node:crypto";
registerHooks({resolve(s,c,n){if(c.parentURL?.endsWith("/IndividualDeletionRegistryPlan.ts")&&s.startsWith(".")&&!s.endsWith(".ts"))return n(s+".ts",c);return n(s,c);}});
const {planIndividualDeletionRegistry:plan}=await import("../src/services/player/IndividualDeletionRegistryPlan.ts");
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
const run=(f,mode="season")=>plan(f.e,mode,f.I);
const paths=r=>r.changes.map(c=>c.path);
const review=f=>{const r=run(f);assert.equal(r.status,"REVIEW",JSON.stringify(r.issues));assert.deepEqual(r.changes,[]);};
test("B1 elimina solo registrazione e profilo della competizione con before-image privata",()=>{const f=fixture(false),before=JSON.stringify(f);const r=run(f);assert.equal(r.status,"PARTIAL_PLAN");assert.equal(r.decision.classification,"B1");assert.equal(r.changes.length,5);assert.ok(paths(r).includes("playerPrivateProfiles/"+pid));assert.ok(r.changes.every(c=>c.after===null));assert.equal(r.internalOnly,true);assert.equal(r.productionWriteAuthorized,false);assert.equal(r.deletionAuthorized,false);assert.equal(JSON.stringify(f),before);});
test("B2 conserva anagrafica, foto, rating, identita e storico",()=>{const f=fixture();const r=run(f);assert.equal(r.status,"PARTIAL_PLAN");assert.equal(r.decision.classification,"B2");assert.deepEqual(paths(r).sort(),["seasonPlayers/roster-now","seasonPlayerKeys/"+key("now")].sort());});
test("B2 eventuale fonte corrente rimossa senza toccare altri campi",()=>{const f=fixture();f.I.players[0].data.historicalImportSources.push({seasonId:"now",seasonName:"2026/27",fileName:"current"});const r=run(f);assert.equal(r.status,"PARTIAL_PLAN");const c=r.changes.find(c=>c.path==="players/"+pid);assert.equal(c.after.baseRating,76);assert.equal(c.after.photoUrl,"example");assert.equal(c.after.historicalImportSources.length,1);assert.equal(c.before.historicalImportSources.length,2);});
test("B3 elimina storico e profilo solo dopo rimozione corrente",()=>{const f=fixture(true,false);const r=run(f,"definitive");assert.equal(r.status,"PARTIAL_PLAN");assert.equal(r.decision.classification,"B3");assert.ok(paths(r).includes("historicalPlayerSeasonStats/history"));assert.ok(paths(r).includes("players/"+pid));assert.equal(run(fixture(),"definitive").status,"BLOCKED");});
test("B3 senza stagione corrente verificata",()=>{const f=fixture(true,false);f.e.currentSeasonId=null;f.e.noCurrentSeasonVerified=true;f.e.seasons.shift();f.I.seasons.shift();assert.equal(run(f,"definitive").status,"PARTIAL_PLAN");});
test("rose attive e premi protetti",()=>{const f=fixture();f.I.seasonPlayers[0].data.status="active";f.e.memberships[0].rosterActive=true;assert.equal(run(f).decision.classification,"BLOCKED_ACTIVE_ROSTER");const g=fixture();g.e.recognitions.push({competitionId:cid,playerId:pid,seasonId:"past",seasonLabel:"2025/26",label:"Miglior portiere",source:"historical",status:"confirmed"});assert.equal(run(g).decision.classification,"BLOCKED_AWARD");});
test("rosa attiva non dichiarata, squadra incoerente e premio non censito bloccano",()=>{for(const modify of [f=>f.I.seasonPlayers[0].data.status="active",f=>f.I.teamEntries.shift(),f=>f.I.players[0].data.achievements=[{name:"Premio"}],f=>f.e.memberships.pop()]){const f=fixture();modify(f);review(f);}});
test("chiavi orfane, alias e registrazioni duplicate bloccano",()=>{for(const modify of [f=>f.I.seasonPlayerKeys[0].data.seasonPlayerId="missing",f=>f.I.seasonPlayerKeys.shift(),f=>f.I.seasonPlayerKeys.push(row("alias",{...f.I.seasonPlayerKeys[0].data})),f=>f.I.seasonPlayers.push(row("duplicate",{...f.I.seasonPlayers[0].data})),f=>f.I.seasonPlayerKeys[0].data.playerId="other"]){const f=fixture();modify(f);review(f);}});
test("ambito altra competizione, anagrafica privata e chiave identita discordanti",()=>{for(const modify of [f=>f.I.historicalPlayerSeasonStats[0].data.competitionId="other",f=>f.I.playerPrivateProfiles[0].data.competitionId="other",f=>f.I.playerPrivateProfiles.push(row("alias",{playerId:pid})),f=>f.I.playerIdentityKeys[0].data.birthYear=1991,f=>f.I.playerIdentityKeys[0].id="wrong"]){const f=fixture();modify(f);review(f);}});
test("inventario incompleto, stagione falsa e fonti non verificate bloccano",()=>{for(const modify of [f=>delete f.I.finalStagePlayers,f=>f.I.seasons[0].data.isCurrent=false,f=>f.I.players[0].data.historicalImportSources.push({seasonId:"unknown",seasonName:"?",fileName:"x"})]){const f=fixture();modify(f);review(f);}});
test("fase finale chiusa conservata o rimossa secondo stagione",()=>{const f=fixture();f.I.seasons[0].data.finalStageClosed=true;f.I.finalStagePlayers.push(row("final",{seasonId:"now",playerId:pid,teamId:"team",role:"Attaccante"}));f.e.memberships.push({...f.e.memberships[0],phase:"finalStage"});const r=run(f);assert.equal(r.status,"PARTIAL_PLAN");assert.ok(paths(r).includes("finalStagePlayers/final"));f.I.seasons[0].data.finalStageClosed=false;review(f);});
test("chiave legacy storica assente segnalata, non inventata",()=>{const f=fixture(true,false);f.I.seasonPlayerKeys=[];const r=run(f,"definitive");assert.equal(r.status,"PARTIAL_PLAN");assert.deepEqual(r.warnings,["ROSA_STORICA_SENZA_CHIAVE"]);});
