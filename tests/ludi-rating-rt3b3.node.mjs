import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
const root = new URL("../", import.meta.url);
registerHooks({resolve(specifier,context,next) {
  if (specifier.startsWith("@/")) return next(new URL(specifier.slice(2)+(specifier.endsWith(".ts")?"":".ts"),root).href,context);
  if (specifier.startsWith(".") && context.parentURL?.startsWith("file:") && !/\.[a-z]+$/i.test(specifier)) {
    const file=new URL(specifier+".ts",context.parentURL);
    if(existsSync(file)) return next(file.href,context);
  }
  return next(specifier,context);
}});
const { buildBuildXiFutSnapshot } = await import("../src/services/games/voting/BuildXiFutSnapshot.ts");
const { buildOfficialSeasonRatings } = await import("../src/services/rating/OfficialSeasonRatings.ts");
const { applyBuildXiPublicationFutSnapshots } = await import("../src/services/games/voting/BuildXiPublicationRules.ts");
const seasonId="league-one_2026-27", playerId="p1";
const input=(patch={})=>({playerId, teamId:"home",role:"Attaccante",baseRating:79,seasonId,competitionId:"league-one",matches:[],reports:[],finalStageMatches:[],finalStageReports:[],teams:[],players:[],matchweekAwards:[],finalStagePlayers:[],...patch});
const official=(patch={})=>{
 const result=buildOfficialSeasonRatings({seasonId,seasonPlayers:[{id:"r1",playerId,seasonId,teamId:"home",role:"Attaccante",status:"active"}],players:[{id:playerId,baseRating:79,firstName:"P",lastName:"Test",...patch}],matches:[],reports:[],finalStageMatches:[],finalStageReports:[],teams:[],publications:[{id:"a1",seasonId,matchweek:1,status:"published",playerOfTheWeekConfirmed:true,ludiWeekPublished:true,confirmedMvpPlayerId:playerId}]});
 return new Map(result.map(row=>[row.playerId,row]));
};
test("Build XI uses official rating and FUT tier, never local base value",()=>{
 const ratings=official();
 const result=buildBuildXiFutSnapshot(input({officialRatings:ratings,baseRating:40}));
 assert.equal(result.futRating,80);
 assert.equal(result.futCard.tier,"gold");
});
test("modern rating unavailable or wrong player fails closed",()=>{
 assert.throws(()=>buildBuildXiFutSnapshot(input()),/BUILD_XI_OFFICIAL_RATING_UNAVAILABLE/);
 assert.throws(()=>buildBuildXiFutSnapshot(input({officialRatings:new Map()})),/BUILD_XI_OFFICIAL_RATING_UNAVAILABLE/);
});
test("NP stays NP; previous publication validation still rejects incomplete card",()=>{
 const result=buildBuildXiFutSnapshot(input({officialRatings:official({baseRating:undefined})}));
 assert.deepEqual(result,{});
 assert.throws(()=>applyBuildXiPublicationFutSnapshots({candidates:[{playerId}],futSnapshots:new Map([[playerId,result]]),competitionName:"League One"}),/BUILD_XI_FUT_SNAPSHOT_INCOMPLETE/);
});
test("legacy seasons retain historical calculations",()=>{
 const result=buildBuildXiFutSnapshot(input({seasonId:"league-one_2025-26",officialRatings:official()}));
 assert.equal(result.futRating,79);
 assert.equal(result.futCard.tier,"silver");
});
test("new publication freezes new rating without mutating original candidate or previous snapshots",()=>{
 const candidate=Object.freeze({playerId,futRating:75,originalRole:"Attaccante"});
 const snapshot=buildBuildXiFutSnapshot(input({officialRatings:official()}));
 const next=applyBuildXiPublicationFutSnapshots({candidates:[candidate],futSnapshots:new Map([[playerId,snapshot]]),competitionName:"League One"});
 assert.equal(next[0].futRating,80);assert.equal(candidate.futRating,75);
});
test("all modern paths use official source; legacy diagnostic not used in modern season",()=>{
 const read=p=>readFileSync(new URL("../"+p,import.meta.url),"utf8");
 const server=read("src/server/games/voting/BuildXiServer.ts");
 assert.equal((server.match(/const officialRatings = await loadBuildXiOfficialRatings\(poll.seasonId\)/g)||[]).length,1);
 assert.ok(server.includes("includeFut ? loadBuildXiOfficialRatings(poll.seasonId) : Promise.resolve(undefined)"));
 assert.equal((server.match(/buildBuildXiFutSnapshot\(\{\s*officialRatings,/g)||[]).length,2);
 assert.ok(server.includes('poll.status !==\n      "ready"'));
 assert.ok(server.includes("getFreshOfficialSeasonRatings(seasonId)"));
 const summary=read("src/server/public/PublicSeasonSummaryServer.ts");
 assert.ok(summary.includes("loadPublicSeasonData(seasonId),"));
 assert.ok(summary.includes("?.performanceScore ?? 0"));
 assert.ok(read("src/application/match-processing/MatchProcessingOrchestrator.ts").includes("!usesSeason202627Rating(context.season.id)"));
});
