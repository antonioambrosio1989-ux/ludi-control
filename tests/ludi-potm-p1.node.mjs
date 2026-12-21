import test from "node:test";
import assert from "node:assert/strict";
import { assignMonthlyFixtures, calculateMonthlySuggestions } from "../src/services/games/voting/BestOfMonthMonthlySelection.ts";
const seasonId="league-one_2026-27", competitionId="league-one";
const fixture=(id,date,extra={})=>({id,data:{seasonId,competitionId,matchweek:10,matchType:"regularSeason",published:true,status:"played",date,time:"20:30",homeTeamId:"a",awayTeamId:"b",...extra}});
const classify=(rows)=>assignMonthlyFixtures(rows,seasonId,competitionId);
test("30 novembre e maggioranza dicembre: matchweek intera in dicembre",()=>{
 const a=classify([fixture("a","2026-11-30"),fixture("b","2026-12-01"),fixture("c","2026-12-02")]);
 assert.deepEqual([...a.values()].map(x=>x.month),["2026-12","2026-12","2026-12"]);
});
test("maggioranza novembre e parita deterministica al mese successivo",()=>{
 assert.equal(classify([fixture("a","2026-11-29"),fixture("b","2026-11-30"),fixture("c","2026-12-01")]).get("c").month,"2026-11");
 assert.equal(classify([fixture("a","2026-11-30"),fixture("b","2026-12-01")]).get("a").month,"2026-12");
});
test("recuperi espliciti, spostati e legacy lontani non alterano la maggioranza",()=>{
 const a=classify([fixture("a","2026-11-30"),fixture("b","2026-12-01"),fixture("c","2026-12-02"),fixture("d","2027-01-03",{calendarRecovery:true}),fixture("e","2027-01-04",{calendarMatchweek:13}),fixture("f","2027-01-05")]);
 assert.deepEqual(a.get("d"),{month:"2027-01",reason:"recovery"});
 assert.deepEqual(a.get("e"),{month:"2027-01",reason:"recovery"});
 assert.deepEqual(a.get("f"),{month:"2027-01",reason:"inferredRecovery"});
 assert.equal(a.get("a").month,"2026-12");
});
test("stagione, coppe, tavolino, riposo, annullate e date impossibili escluse",()=>{
 const a=classify([fixture("a","2026-12-01"),fixture("z","2026-12-01",{seasonId:"other"}),fixture("b","2026-12-01",{matchType:"titlePlayoff"}),fixture("c","2026-12-01",{status:"walkover"}),fixture("d","2026-12-01",{status:"postponed"}),fixture("e","2026-12-01",{awayTeamId:"__ludi_bye__"}),fixture("f","2026-12-01",{status:"cancelled"}),fixture("g","2026-02-31"),fixture("h","2026-12-01",{published:false})]);
 assert.deepEqual([...a.keys()],["a"]);
});
const report=(m,players,votes={},extra={})=>({id:m,data:{matchId:m,status:"published",data:{matchId:m,status:"played",homeScore:2,awayScore:0,homePresentPlayerIds:players,awayPresentPlayerIds:[],performances:Object.fromEntries(players.map(p=>[p,{playerId:p,teamId:"a",status:votes[p]===null?"sv":"rated",vote:votes[p]??7,assists:p==="p0"?1:0}])),goals:[{scorerPlayerId:"p0",type:"action"},{scorerPlayerId:"p0",type:"ownGoal"}],mvpPlayerId:"p0",...extra}}});
const players=Array.from({length:9},(_,i)=>({id:"p"+i,data:{firstName:"Player",lastName:String(i)}}));
const members=players.map((p,i)=>({id:"r"+i,data:{seasonId,playerId:p.id,teamId:"a",status:"active",role:i===0?"Portiere":"Attaccante"}}));
const teams=[{id:"a",data:{name:"Casa"}},{id:"b",data:{name:"Avversario"}}];
const base={seasonId,competitionId,month:"2026-12",players,members,teams};
test("sette migliori, 50%, SV e dettaglio coerente con media e conteggi",()=>{
 const all=players.map(p=>p.id), matches=[fixture("a","2026-11-30"),fixture("b","2026-12-01"),fixture("c","2026-12-02"),fixture("d","2026-12-07",{matchweek:11,status:"scheduled"})];
 const r=[report("a",all,{p0:9,p8:10}),report("b",all.filter(p=>p!=="p8"),{p0:null}),report("c",all.filter(p=>p!=="p8"),{p0:8})];
 const result=calculateMonthlySuggestions({...base,matches,reports:r});
 assert.equal(result.length,7);assert.equal(result[0].playerId,"p0");assert.equal(result.some(p=>p.playerId==="p8"),false);
 const p=result[0];assert.equal(p.appearances,3); assert.equal(p.teamMatches,3); assert.equal(p.ratedMatches,2);assert.equal(p.averageVote,8.5);
 assert.deepEqual(p.performances.map(x=>x.vote),[9,null,8]);assert.equal(p.performances[0].date,"2026-11-30");assert.equal(p.performances[0].opponent,"Avversario");
 assert.equal(p.performances[0].goals,1);assert.equal(p.performances[0].assists,1);assert.equal(p.performances[0].cleanSheet,true);assert.equal(p.performances[0].isMvp,true);
 assert.equal(calculateMonthlySuggestions({...base,month:"2026-11",matches,reports:r}).length,0);
});
test("una gara recuperata compare una volta solo nel mese effettivo",()=>{
 const matches=[fixture("a","2026-11-30"),fixture("b","2026-12-01"),fixture("c","2026-12-02"),fixture("d","2027-01-03",{calendarRecovery:true})];
 const reports=matches.map(m=>report(m.id,["p0"],{p0:8}));
 assert.deepEqual(calculateMonthlySuggestions({...base,matches,reports})[0].performances.map(p=>p.matchId),["a","b","c"]);
 assert.deepEqual(calculateMonthlySuggestions({...base,month:"2027-01",matches,reports})[0].performances.map(p=>p.matchId),["d"]);
});
test("tabellini non pubblicati e non giocati non contano, duplicati bloccati",()=>{
 const matches=[fixture("a","2026-12-01"),fixture("b","2026-12-02",{status:"scheduled"}),fixture("c","2026-12-03")];
 const reports=[report("a",["p0"]),report("b",["p0"]),{...report("c",["p0"]),data:{...report("c",["p0"]).data,status:"draft"}}];
 assert.equal(calculateMonthlySuggestions({...base,matches,reports})[0].teamMatches,1);
 assert.throws(()=>calculateMonthlySuggestions({...base,matches,reports:[...reports,report("a",["p0"])]}),/MONTHLY_REPORT_DUPLICATE/);
});
