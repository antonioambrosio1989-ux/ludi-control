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
const { createSeasonRatingContext } = await import("../src/services/rating/LudiSeasonRatingContext.ts");
const { calculateFirebasePlayerStats } = await import("../src/services/stats/FirebasePlayerStatsCalculator.ts");
const { PlayerStatisticsCalculator } = await import("../src/capabilities/analytics/calculators/players/PlayerStatisticsCalculator.ts");
const { buildPlayerRatings, buildTeamStrength } = await import("../src/services/rating/RatingPlayerBuilder.ts");

const seasonId = "league-one_2026-27", old = "league-one_2025-26";
const playerId = "p1";
const temp = "__ludi_temp_gk__|home|Mario|Rossi|test";
const archived = "__ludi_temp_lineup_guest__|home|archived-" + "a".repeat(64) + "|Attaccante|Mario%20Rossi";
const award = (matchweek=1, winner=playerId, patch={})=>({
  id: seasonId+"-mw"+matchweek, seasonId, matchweek, status:"published",
  playerOfTheWeekConfirmed:true, ludiWeekPublished:true, confirmedMvpPlayerId:winner, ...patch,
});
const row = (n,vote,opts={})=>{
  const id="m"+n, actualSeason=opts.seasonId??seasonId, idPlayer=opts.playerId??playerId;
  const match={id,seasonId:actualSeason,matchweek:opts.matchweek??n,homeTeamId:"home",awayTeamId:"away",
    status:"played",date:"2026-10-"+String(n).padStart(2,"0"),time:"21:30",published:true};
  const performance={playerId:idPlayer,teamId:"home",status:vote===undefined?"sv":"rated",vote,goals:2,assists:1,yellowCards:1,redCards:0};
  const data={status:opts.walkover?"walkover":"played",homeScore:2,awayScore:1,
    homePresentPlayerIds:[idPlayer],awayPresentPlayerIds:[],performances:{[idPlayer]:performance},
    mvpPlayerId:opts.mvp===false?undefined:idPlayer,goals:[]};
  const report={matchId:id,status:opts.draft?"draft":"published",data};
  return {match,report};
};
const matchesOf=rows=>rows.map(r=>r.match), reportsOf=rows=>rows.map(r=>r.report);
const individual=(rows,ratingContext,id=playerId,extra={})=>calculateFirebasePlayerStats({
  playerId:id,matches:matchesOf(rows),reports:reportsOf(rows),teams:[],ratingContext,...extra,
});
const aggregate=(rows,ratingContext,scope=seasonId)=>PlayerStatisticsCalculator.calculate({
  seasonId:scope,matches:matchesOf(rows),reports:reportsOf(rows),ratingContext,
});
const rated=(statistics,ratingContext,baseRating=75)=>buildPlayerRatings({
  seasonPlayers:[{playerId,teamId:"home",baseRating}],statistics,ratingContext,
})[0];
const fromIndividual=result=>({...result.stats,playerId,teamId:"home",averageRating:result.stats.averageVote??0,
  cleanSheetCount:result.stats.cleanSheets,goalsConceded:0});
const stripRating=({ratingVariation,...rest})=>rest;
const rows=[row(1,8),row(2,7.5),row(3,4.5),row(4,9.5),row(5,5.5)];
test("i due calcolatori concordano sulla nuova scala; POTW soltanto nel builder",()=>{
  const context=createSeasonRatingContext(seasonId,[award(),award(),award(2)]);
  const a=aggregate(rows,context)[0], b=individual(rows,context);
  assert.equal(a.ratingVariation,2.25);assert.equal(b.stats.ratingVariation,2.25);
  assert.equal(a.mvp,5);assert.equal(b.stats.mvp,5);
  for(const s of [a,fromIndividual(b)]){
    const first=rated([s],context);
    assert.equal(first.performanceScore,4.25);
    assert.equal(first.currentRating,79);
    assert.deepEqual(rated([s],context),first);
  }
});
test("nessun contesto: identico comportamento legacy, anche nel 2026/27",()=>{
  assert.equal(aggregate(rows)[0].ratingVariation,6.25);
  assert.equal(individual(rows).stats.ratingVariation,6.25);
});
test("nessuna regressione sui conteggi e sulle medie",()=>{
  const context=createSeasonRatingContext(seasonId,[award()]);
  assert.deepEqual(stripRating(aggregate(rows,context)[0]),stripRating(aggregate(rows)[0]));
  const before=individual(rows),after=individual(rows,context);
  assert.deepEqual(stripRating(after.stats),stripRating(before.stats));
  assert.deepEqual(after.history,before.history);
});
test("storico passato mantiene il vecchio bonus MVP senza nuovo premio",()=>{
  const past=rows.map((r,i)=>row(i+1,r.report.data.performances[playerId].vote,{seasonId:old}));
  const context=createSeasonRatingContext(old,[award(1,playerId,{seasonId:old})]);
  assert.deepEqual(aggregate(past,context,old),aggregate(past,undefined,old));
  assert.deepEqual(individual(past,context),individual(past));
  assert.deepEqual(rated(aggregate(past,context,old),context),rated(aggregate(past,undefined,old)));
});
test("SV, tabellino non pubblicato e tavolino non modificano il rating nuovo",()=>{
  const games=[row(1,undefined),row(2,10,{draft:true}),row(3,10,{walkover:true})];
  const context=createSeasonRatingContext(seasonId,[]);
  assert.equal(aggregate(games,context)[0].ratingVariation,0);
  assert.equal(individual(games,context).stats.ratingVariation,0);
});
test("Final Stage della stessa stagione mantiene la stessa scala, senza altro bonus",()=>{
  const context=createSeasonRatingContext(seasonId,[award()]);
  const final=row(2,10);
  const a=individual([row(1,8)],context,playerId,{finalStageMatches:[final.match],finalStageReports:[final.report]});
  assert.equal(a.stats.ratingVariation,3);
  assert.equal(rated([fromIndividual(a)],context).performanceScore,4);
});
test("un recupero non dipende dal numero di MW; due gare sono due prestazioni",()=>{
  const context=createSeasonRatingContext(seasonId,[award()]);
  const games=[row(1,8,{matchweek:13}),row(2,9,{matchweek:2}),row(3,7.5,{matchweek:13})];
  assert.equal(aggregate(games,context)[0].ratingVariation,3.25);
  assert.equal(individual(games,context).stats.ratingVariation,3.25);
  assert.equal(rated(aggregate(games,context),context).performanceScore,4.25);
});
test("provvisori e archiviati esclusi anche quando vincitori POTW",()=>{
  const context=createSeasonRatingContext(seasonId,[award(1,temp),award(2,archived)]);
  const games=[row(1,10,{playerId:temp}),row(2,10,{playerId:archived})];
  assert.equal(aggregate(games,context).length,0);
  assert.equal(individual(games,context,temp).stats.ratingVariation,0);
  assert.equal(individual(games,context,archived).stats.ratingVariation,0);
  assert.equal(buildPlayerRatings({seasonPlayers:[temp,archived].map(playerId=>({playerId,teamId:"home",baseRating:75})),statistics:[],ratingContext:context}).length,0);
});
test("POTW anche con base NP: conservato senza rendere visibile un rating",()=>{
  const context=createSeasonRatingContext(seasonId,[award()]);
  const result=buildPlayerRatings({seasonPlayers:[{playerId,teamId:"home"}],statistics:aggregate([row(1,8)],context),ratingContext:context})[0];
  assert.equal(result.hasRating,false);assert.equal(result.currentRating,undefined);
  assert.equal(result.performanceScore,2);
});
test("bonus applicato una sola volta, aggiornamento/revoca e limiti 40-99",()=>{
  const a=createSeasonRatingContext(seasonId,[award(),award()]);
  const b=createSeasonRatingContext(seasonId,[award(1,playerId,{status:"draft"})]);
  const s=aggregate([row(1,10)],a);
  assert.equal(rated(s,a).performanceScore,3);
  assert.equal(rated(s,b).performanceScore,2);
  assert.equal(rated(s,a,98).currentRating,99);
  assert.equal(rated(aggregate([row(1,4)],b),b,41).currentRating,40);
  assert.equal(buildTeamStrength({teamId:"home",ratedPlayers:[rated(s,a)]}).strength,78);
});
test("un contesto di altra stagione viene rifiutato, non miscelato",()=>{
  const context=createSeasonRatingContext(old,[]);
  assert.throws(()=>aggregate(rows,context),/does not match the season/);
  assert.throws(()=>individual(rows,context),/does not match the season/);
});
