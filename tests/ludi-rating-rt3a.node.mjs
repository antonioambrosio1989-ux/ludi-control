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

const { buildRatingTimeline } = await import("../src/services/rating/LudiRatingTimeline.ts");
const { calculateFirebasePlayerStats } = await import("../src/services/stats/FirebasePlayerStatsCalculator.ts");
const { createSeasonRatingContext } = await import("../src/services/rating/LudiSeasonRatingContext.ts");
const seasonId="league-one_2026-27", playerId="p1";
const match=(id,date,matchweek=1,patch={})=>({id,date,matchweek,seasonId,time:"20:30",status:"played",homeTeamId:"home",awayTeamId:"away",...patch});
const hist=(matchId,vote,phase="regularSeason")=>({matchId,vote,phase,label:matchId,status:vote===undefined?"sv":"rated",isMvp:true});
const award=(matchweek,ids,patch={})=>({id:"a"+matchweek,seasonId,matchweek,status:"published",playerOfTheWeekConfirmed:true,ludiWeekPublished:true,confirmedMvpPlayerId:playerId,calendarAwardMatchIds:ids,...patch});
const build=(patch={})=>buildRatingTimeline({seasonId,playerId,baseRating:76,matches:[],finalStageMatches:[],awards:[],history:[],expectedMatchVariation:0,...patch});
test("ordine reale, recuperi, data, SV, tavolino escluso, decimali conservati",()=>{
  const matches=[match("a","2026-10-12",2),match("b","2026-10-05",13),match("c","2026-10-13",2),match("d","2026-10-14"),match("e","2026-10-15")];
  const timeline=build({matches,history:[hist("a",6.5),hist("b",6.5),hist("c",undefined),{...hist("d",10),status:"walkover"},hist("e",5.5)],expectedMatchVariation:.25});
  assert.deepEqual(timeline.cells.map(c=>[c.number,c.matchId,c.date,c.rating,c.trend]),[[1,"b","2026-10-05",76,"stable"],[2,"a","2026-10-12",77,"rising"],[3,"c","2026-10-13",77,"stable"],[4,"e","2026-10-15",76,"falling"]]);
});
test("POTW una volta, snapshot prevale, ultimo incontro del periodo e bonus separato",()=>{
  const a=award(2,["b","a"]), b=award(3,["unknown"]);
  const timeline=build({matches:[match("a","2026-10-05",9),match("b","2026-10-08",1)],history:[hist("b",8),hist("a",8)],awards:[a,a,b],expectedMatchVariation:2});
  assert.deepEqual(timeline.cells.map(c=>[c.rating,c.potwBonus]),[[77,0],[79,1]]);
  assert.equal(timeline.current,80);assert.equal(timeline.unattachedBonus,1);assert.equal(timeline.potwBonus,2);
});
test("nessun arrotondamento o limite intermedio, finale uguale al motore",()=>{
  const t=build({baseRating:98,matches:[match("a","2026-10-05"),match("b","2026-10-06"),match("c","2026-10-07")],history:[hist("a",10),hist("b",10),hist("c",4)],expectedMatchVariation:2});
  assert.deepEqual(t.cells.map(c=>c.rating),[99,99,99]);assert.equal(t.current,99);
});
test("NP resta NP; finali incluse, bonus da bozze ignorato",()=>{
  const t=build({baseRating:undefined,finalStageMatches:[match("a","2026-10-05")],history:[hist("a",10,"finalStage")],awards:[award(1,[],{status:"draft"})],expectedMatchVariation:2});
  assert.equal(t.current,undefined);assert.equal(t.cells[0].rating,undefined);assert.equal(t.potwBonus,0);
});
test("dati anomali non producono una cronologia ingannevole",()=>{
  const m=match("a","2026-02-31");
  assert.throws(()=>build({matches:[m],history:[hist("a",6)]}));
  assert.throws(()=>build({matches:[match("a","2026-10-05")],history:[hist("a",10)]}));
  assert.throws(()=>build({matches:[match("a","2026-10-05",{},{status:"postponed"})],history:[hist("a",6)]}));
});
test("rosa ufficiale e trasferimento; recupero usa appartenenza originale, data grafica effettiva",()=>{
  const rows=[match("a","2026-10-10",1,{originalScheduledDate:"2026-10-01"}),match("b","2026-10-11",2)];
  const reports=rows.map(m=>({matchId:m.id,status:"published",data:{status:"played",homeScore:1,awayScore:0,homePresentPlayerIds:[playerId],awayPresentPlayerIds:[],performances:{p1:{playerId,status:"rated",vote:8}},goals:[]}}));
  const result=calculateFirebasePlayerStats({playerId,matches:rows,reports,teams:[],ratingContext:createSeasonRatingContext(seasonId,[]),seasonPlayers:[{playerId,teamId:"new",initialTeamId:"home",transferHistory:[{effectiveDate:"2026-10-05",fromTeamId:"home",toTeamId:"new"}]}]});
  assert.equal(result.stats.ratingVariation,1);
  assert.deepEqual(build({matches:rows,history:result.history,expectedMatchVariation:1}).cells.map(c=>c.date),["2026-10-10"]);
});
