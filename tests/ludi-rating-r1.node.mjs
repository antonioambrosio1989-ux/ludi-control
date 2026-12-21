import { test } from "node:test";
import assert from "node:assert/strict";
import {
  usesSeason202627Rating,
  calculateSeasonMatchRatingDelta,
  collectSeasonPotwRatingBonuses,
} from "../src/services/rating/LudiRatingPolicy.ts";
const seasonId = "league-one_2026-27";
const old = "league-one_2025-26";
const cases = [[4,-2,-1],[4.5,-1,-.75],[5,-.5,-.5],[5.5,-.25,-.25],[6,0,0],[6.5,.25,.25],[7,.5,.5],[7.5,.75,.5],[8,1,.75],[8.5,1.25,.75],[9,1.5,1],[9.5,1.75,1],[10,2,1]];
const award = (matchweek=1, winner="p1", patch={}) => ({
  id: `${seasonId}-mw${matchweek}`, seasonId, matchweek, status:"published",
  confirmedMvpPlayerId:winner, playerOfTheWeekConfirmed:true, ludiWeekPublished:true,
  ...patch,
});
test("nuova scala completa: 13 voti, MVP neutro", () => {
  for (const [vote,expected] of cases)
    for (const isMvp of [false,true])
      assert.equal(calculateSeasonMatchRatingDelta({seasonId,vote,isMvp}),expected);
});
test("stagioni precedenti: ogni voto e bonus MVP invariati", () => {
  for (const [vote,,legacy] of cases)
    for (const isMvp of [false,true])
      assert.equal(calculateSeasonMatchRatingDelta({seasonId:old,vote,isMvp}),legacy+(isMvp?1:0));
});
test("perimetro esatto delle tre competizioni e nessun automatismo per altre stagioni", () => {
  for(const id of ["premier-league_2026-27","championship_2026-27",seasonId])
    assert.equal(usesSeason202627Rating(id),true);
  for(const id of [old,"league-one_2027-28","2026-27","x_2026-27","",seasonId+"-copy"])
    assert.equal(usesSeason202627Rating(id),false);
});
test("SV o voto non valido: zero, anche con MVP; legacy preservato", () => {
  for(const vote of [undefined,NaN,Infinity,-Infinity,3,11,7.25,null,"8"])
    assert.equal(calculateSeasonMatchRatingDelta({seasonId,vote,isMvp:true}),0);
  assert.equal(calculateSeasonMatchRatingDelta({seasonId:old,isMvp:true}),1);
});
test("un punto per premio, non per partita, duplicati deduplicati", () => {
  const result=collectSeasonPotwRatingBonuses(seasonId,[award(),award(),award(2,"p1",{calendarAwardMatchIds:["a","b"],calendarAwardDateRange:{from:"2026-12-01",to:"2026-12-07"}}),award(3,"p2")]);
  assert.deepEqual([...result],[["p1",2],["p2",1]]);
});
test("bozze, premi non pubblicati, non confermati e altri campionati esclusi", () => {
  const result=collectSeasonPotwRatingBonuses(seasonId,[
    award(1,"p1",{status:"draft"}),award(2,"p1",{ludiWeekPublished:false}),
    award(3,"p1",{playerOfTheWeekConfirmed:false}),award(4,"p1",{seasonId:"championship_2026-27"}),
    award(5,"p1",{seasonId:old}),award(6,"p1",{confirmedMvpPlayerId:undefined}),
    award(7,""),award(0),award(1.5),award(8," p1 "),
    award(9,"p2"),
  ]);
  assert.deepEqual([...result],[["p2",1]]);
});
test("nessun nuovo bonus nelle stagioni precedenti",()=> {
  assert.equal(collectSeasonPotwRatingBonuses(old,[award(1,"p1",{seasonId:old})]).size,0);
});
test("correzione, revoca e ricalcolo non cumulativo",()=>{
  assert.equal(collectSeasonPotwRatingBonuses(seasonId,[award()]).get("p1"),1);
  const updated=collectSeasonPotwRatingBonuses(seasonId,[award(1,"p2")]);
  assert.equal(updated.get("p1"),undefined);
  assert.equal(updated.get("p2"),1);
  assert.equal(collectSeasonPotwRatingBonuses(seasonId,[award(1,"p2",{status:"draft"})]).size,0);
});
test("due vincitori incompatibili non vengono scelti arbitrariamente",()=>{
  assert.throws(()=>collectSeasonPotwRatingBonuses(seasonId,[award(1,"p1"),award(1,"p2")]),/Conflicting published POTW/);
});
test("ricalcolo retroattivo esempio: somma prestazioni e premi, MVP non incide",()=>{
  const results=[8,7.5,4.5,9.5,5.5].map(vote=>calculateSeasonMatchRatingDelta({seasonId,vote,isMvp:true}));
  const bonuses=collectSeasonPotwRatingBonuses(seasonId,[award(),award(2)]);
  const rating=75+results.reduce((a,b)=>a+b,0)+(bonuses.get("p1")??0);
  assert.equal(rating,79.25);
  assert.equal(Math.round(rating),79);
});
