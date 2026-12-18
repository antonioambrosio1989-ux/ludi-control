import { test } from "vitest";
import assert from "node:assert/strict";
import { buildPlayerCleanupAudit, E2_COLLECTIONS, type AuditInventory } from "../src/services/player/PlayerCleanupReadModel";
import { parseCleanupReviewReport, canSelectForReview, changeCleanupSelection, filterCleanupEntries, appearanceLabel, cleanupReasonLabel } from "../src/services/player/PlayerCleanupReviewModel";

function fixture() {
  const inventory: AuditInventory = Object.fromEntries([...E2_COLLECTIONS,"reportVersions"].map(k=>[k,[]]));
  inventory.players.push(
    {id:"p1",data:{firstName:"Mario",lastName:"Ròssi",competitionId:"league-one"}},
    {id:"p2",data:{firstName:"Luigi",lastName:"Verdi",competitionId:"league-one"}},
    {id:"p3",data:{firstName:"Anna",lastName:"Bianchi",competitionId:"league-one"}},
    {id:"p4",data:{firstName:"Marco",lastName:"Neri",competitionId:"league-one"}},
    {id:"other",data:{firstName:"Carlo",lastName:"Rossi",competitionId:"other"}});
  inventory.seasons.push({id:"s",data:{status:"active",name:"2026/27"}});
  inventory.seasonPlayers.push({id:"r",data:{playerId:"p2",seasonId:"s",teamId:"t",status:"active"}});
  inventory.matchReportDrafts.push({id:"draft",data:{playerId:"p3"}});
  return {...buildPlayerCleanupAudit(inventory,"league-one"),documentsRead:10,consistentSnapshot:false as const};
}
const find = (id:string)=>fixture().entries.find(e=>e.playerId===id)!;
test("accepts E2 diagnostic response",()=>{const r=fixture();assert.equal(parseCleanupReviewReport(r,"league-one"),r);assert.equal(r.entries.length,4);});
test("rejects stale competition",()=>assert.throws(()=>parseCleanupReviewReport(fixture(),"premier"),/non valida/));
test("rejects unexpected deletion authorization",()=>assert.throws(()=>parseCleanupReviewReport({...fixture(),deletionAuthorized:true},"league-one"),/non valida/));
test("rejects incomplete or malformed payload",()=>{const r=fixture();assert.throws(()=>parseCleanupReviewReport({...r,entries:[{playerId:"p1"}]},"league-one"));assert.throws(()=>parseCleanupReviewReport({...r,entries:[{...r.entries[0],matches:[{}]},...r.entries.slice(1)]},"league-one"));});
test("rejects mismatched counts and duplicate ids",()=>{const r=fixture();assert.throws(()=>parseCleanupReviewReport({...r,counts:{...r.counts,total:99}},"league-one"));assert.throws(()=>parseCleanupReviewReport({...r,entries:[r.entries[0],r.entries[0],...r.entries.slice(2)]},"league-one"));});
test("only candidates can be selected",()=>{assert.equal(canSelectForReview(find("p1")),true);assert.equal(canSelectForReview(find("p2")),false);assert.equal(canSelectForReview(find("p3")),false);});
test("defensive threshold and reason checks",()=>{const e=find("p1");assert.equal(canSelectForReview({...e,knownAppearances:5,upperAppearances:5}),true);assert.equal(canSelectForReview({...e,knownAppearances:5,upperAppearances:6}),false);assert.equal(canSelectForReview({...e,reasons:["MVP_PARTITA"]}),false);assert.equal(canSelectForReview({...e,reviewReasons:["TABELLINO_DUPLICATO"]}),false);});
test("manual selection and deselection never include blocked or missing ids",()=>{const entries=fixture().entries;let ids=changeCleanupSelection(entries,[],"p1",true);ids=changeCleanupSelection(entries,ids,"p4",true);assert.deepEqual(ids,["p1","p4"]);ids=changeCleanupSelection(entries,[...ids,"other"],"p2",true);assert.deepEqual(ids,["p1","p4"]);assert.deepEqual(changeCleanupSelection(entries,ids,"p1",false),["p4"]);});
test("filter supports candidates, protected, review and all",()=>{const e=fixture().entries;assert.equal(filterCleanupEntries(e,"candidate","",[]).length,2);assert.equal(filterCleanupEntries(e,"protected","",[])[0].playerId,"p2");assert.equal(filterCleanupEntries(e,"review","",[])[0].playerId,"p3");assert.equal(filterCleanupEntries(e,"all","",[]).length,4);});
test("search normalized surname/name and ID",()=>{const e=fixture().entries;assert.equal(filterCleanupEntries(e,"all","rossi mario",[])[0].playerId,"p1");assert.equal(filterCleanupEntries(e,"all","mario rossi",[])[0].playerId,"p1");assert.equal(filterCleanupEntries(e,"all","p2",[])[0].playerId,"p2");});
test("selected tab excludes protected or missing ids",()=>assert.deepEqual(filterCleanupEntries(fixture().entries,"selected","",["p1","p2","other"]).map(e=>e.playerId),["p1"]));
test("range and reason labels display diagnostic uncertainty",()=>{const e=find("p1");assert.equal(appearanceLabel({...e,knownAppearances:3,upperAppearances:5}),"3–5");assert.equal(appearanceLabel({...e,knownAppearances:5,upperAppearances:5}),"5");assert.equal(cleanupReasonLabel("RIFERIMENTI_OPERATIVI:gamesVotingPolls"),"Riferimenti operativi: Votazioni");});
