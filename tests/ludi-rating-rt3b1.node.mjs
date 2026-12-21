import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";

// Resolve the application's @/ and extensionless TS imports only for this
// isolated Node test. No Firebase SDK, env variables, or production access.
const root = new URL("../", import.meta.url);
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("@/")) {
      const file = new URL(specifier.slice(2) + (specifier.endsWith(".ts") ? "" : ".ts"), root);
      return next(file.href, context);
    }
    if (specifier.startsWith(".") && context.parentURL?.startsWith("file:") &&
        !/\.[a-z]+$/i.test(specifier)) {
      const file = new URL(specifier + ".ts", context.parentURL);
      if (existsSync(file)) return next(file.href, context);
    }
    return next(specifier, context);
  },
});

const { buildOfficialSeasonRatings } = await import("../src/services/rating/OfficialSeasonRatings.ts");
const { buildMvpEntries } = await import("../src/application/public-summary/buildMvpEntries.ts");
const seasonId="league-one_2026-27", playerId="p1";
const profile=(id,baseRating=76)=>({id,baseRating,firstName:id,lastName:"Test"});
const roster=(id,patch={})=>({id:"r-"+id,playerId:id,seasonId,teamId:"home",role:"Attaccante",status:"active",...patch});
const row=(id,vote,opts={})=>{
  const player=opts.playerId??playerId;
  return {match:{id,seasonId,matchweek:opts.matchweek??1,homeTeamId:"home",awayTeamId:"away",status:"played",date:opts.date??"2026-10-05",time:"20:30",published:true,...opts.match},
  report:{matchId:id,status:opts.draft?"draft":"published",data:{status:opts.walkover?"walkover":"played",homeScore:2,awayScore:1,
    homePresentPlayerIds:[player],awayPresentPlayerIds:[],performances:{[player]:{playerId:player,status:vote===undefined?"sv":"rated",vote,assists:0}},mvpPlayerId:player,goals:[]}}};
};
const award=(week,winner=playerId,patch={})=>({id:"a"+week,seasonId,matchweek:week,status:"published",playerOfTheWeekConfirmed:true,ludiWeekPublished:true,confirmedMvpPlayerId:winner,...patch});
const input=(rows=[],patch={})=>({seasonId,seasonPlayers:[roster(playerId)],players:[profile(playerId)],matches:rows.map(r=>r.match),reports:rows.map(r=>r.report),finalStageMatches:[],finalStageReports:[],teams:[],publications:[],...patch});
test("rating stagionale unico: recuperi, finali, MVP neutro, POTW deduplicato",()=>{
 const a=row("a",8),b=row("b",9.5,{matchweek:13,date:"2026-10-06"}),f=row("f",4);
 const data=input([a,b],{finalStageMatches:[f.match],finalStageReports:[f.report],publications:[award(1),award(1),award(2),award(3,playerId,{status:"draft"})]});
 const result=buildOfficialSeasonRatings(data)[0];
 assert.equal(result.performanceScore,2.75);assert.equal(result.currentRating,79);
 const mvp=buildMvpEntries({...data,officialRatings:[result]});
 assert.equal(mvp[0].rating,79);assert.equal(mvp[0].matchId,"b");
 const legacy=buildMvpEntries(data);
 assert.equal(legacy[0].rating,80);
});
test("snapshot completo ripetibile, revoca POTW, niente doppio bonus",()=>{
 const data=input([row("a",6)],{publications:[award(1)]});
 assert.equal(buildOfficialSeasonRatings(data)[0].currentRating,77);
 assert.equal(buildOfficialSeasonRatings(data)[0].currentRating,77);
 assert.equal(buildOfficialSeasonRatings({...data,publications:[]})[0].currentRating,76);
});
test("rose, trasferimenti e date originali; assenze, SV, tavolino e bozze",()=>{
 const rows=[row("a",8,{date:"2026-10-12",match:{originalScheduledDate:"2026-10-01"}}),row("b",10,{date:"2026-10-13"}),row("c",10,{draft:true}),row("d",undefined),row("e",10,{walkover:true})];
 const data=input(rows,{seasonPlayers:[roster(playerId,{teamId:"new",initialTeamId:"home",transferHistory:[{fromTeamId:"home",toTeamId:"new",effectiveDate:"2026-10-05"}]})]});
 assert.equal(buildOfficialSeasonRatings(data)[0].performanceScore,1);
});
test("NP, provvisori, profilo assente, altre stagioni",()=>{
 const temp="__ludi_temp_gk__|home|Mario|Rossi|test";
 const p="p2";
 const data=input([row("a",10,{playerId:p}),row("b",10,{playerId:temp})],{seasonPlayers:[roster(p),roster(temp),roster("missing"),roster("old",{seasonId:"league-one_2025-26"})],players:[{...profile(p),baseRating:undefined},profile(temp),profile("old")],publications:[award(1,p)]});
 const ratings=buildOfficialSeasonRatings(data);
 assert.deepEqual(ratings.map(r=>r.playerId),[p]);assert.equal(ratings[0].hasRating,false);assert.equal(ratings[0].performanceScore,3);
 assert.throws(()=>buildOfficialSeasonRatings({...data,seasonId:"league-one_2025-26"}));
});
test("riferimenti duplicati o premi incompatibili non producono valori falsi",()=>{
 const a=row("a",10);
 assert.throws(()=>buildOfficialSeasonRatings(input([a,a])));
 assert.throws(()=>buildOfficialSeasonRatings(input([a],{reports:[a.report,a.report]})));
 assert.throws(()=>buildOfficialSeasonRatings(input([a],{seasonPlayers:[roster(playerId),roster(playerId)]})));
 assert.throws(()=>buildOfficialSeasonRatings(input([a],{publications:[award(1),award(1,"p2")]})));
});
test("partita fuori stagione o non pubblicata non modifica rating",()=>{
 const data=input([row("a",10,{match:{seasonId:"championship_2026-27"}}),row("b",10,{match:{published:false}})]);
 assert.equal(buildOfficialSeasonRatings(data)[0].currentRating,76);
});
