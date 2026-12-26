import test from "node:test";
import assert from "node:assert/strict";
import {registerHooks} from "node:module";
import {readFileSync} from "node:fs";
registerHooks({resolve(s,c,n){if(s.startsWith(".")&&!s.endsWith(".ts")&&/IndividualDeletionInspection\.ts$/.test(c.parentURL??""))return n(s+".ts",c);return n(s,c);}});
const {buildIndividualInspection:inspect,INSPECTION_COLLECTIONS}=await import("../src/services/player/IndividualDeletionInspection.ts");
const row=(id,data)=>({id,data});
function fixture(){
 const inv=Object.fromEntries(INSPECTION_COLLECTIONS.map(c=>[c,[]]));
 inv.players=[row("p",{competitionId:"one",firstName:"Mario",lastName:"Rossi"})];
 inv.seasons=[row("s",{competitionId:"one",status:"active",name:"2026/27"}),row("old",{competitionId:"one",status:"completed",name:"2013"}),row("foreign",{competitionId:"two",status:"active"})];
 inv.teams=[row("t",{name:"Aston Villa"})];
 inv.seasonPlayers=[row("roster",{playerId:"p",seasonId:"s",teamId:"t",status:"active"}),row("foreign",{playerId:"p",seasonId:"foreign",teamId:"t",status:"active"})];
 inv.matches=[row("m",{seasonId:"s",homeTeamId:"t",awayTeamId:"a",date:"2026-10-01"}),row("outside",{seasonId:"foreign"})];
 const report={status:"published",data:{status:"played",homePresentPlayerIds:["p"],performances:{p:{playerId:"p",status:"rated",vote:7,goals:1,assists:2,yellowCards:1,redCards:0}}}};
 inv.matchReports=[row("r",{...report,matchId:"m",seasonId:"s"}),row("r2",{...report,matchId:"outside",seasonId:"foreign"}),row("r3",{...report,matchId:"m",seasonId:"foreign"})];
 inv.historicalPlayerSeasonStats=[row("h",{playerId:"p",seasonId:"old",competitionId:"one",appearances:10,goals:4,assists:1})];
 return inv;
}
test("current roster, career, historic totals separated, foreign references excluded",()=>{
 const r=inspect(fixture(),"one","p",[{seasonId:"s",teamId:"t",active:true}]);
 assert.match(r.protections[0],/Aston Villa/);
 assert.equal(r.memberships.length,1);assert.equal(r.matches.length,1);
 assert.equal(r.goals,1);assert.equal(r.assists,2);assert.equal(r.yellowCards,1);
 assert.equal(r.historical[0].count,10);
 assert.equal(r.deletionAuthorized,false);
});
test("inactive team not a confirmed active roster; still never authorizes",()=>{
 const r=inspect(fixture(),"one","p",[{seasonId:"s",teamId:"t",active:false}]);
 assert.equal(r.protections.length,0);assert.equal(r.productionWriteAuthorized,false);
});
test("exact published historical award with season, no foreign or draft award",()=>{
 const i=fixture();i.hallOfFame=[row("h",{competitionId:"one",seasonId:"old",playerId:"p",winnerType:"player",status:"published",category:"Miglior portiere",seasonLabel:"2013"}),row("f",{competitionId:"two",seasonId:"foreign",playerId:"p",winnerType:"player",status:"published"}),row("d",{competitionId:"one",seasonId:"old",playerId:"p",winnerType:"player",status:"draft"})];
 const r=inspect(i,"one","p",[]);assert.equal(r.protections.length,1);assert.match(r.protections[0],/Miglior portiere \(2013\)/);
});
test("missing and foreign profile or missing collection fail closed",()=>{
 const i=fixture();assert.throws(()=>inspect(i,"two","p",[]),/PLAYER_NOT_FOUND/);
 delete i.matches;assert.throws(()=>inspect(i,"one","p",[]),/INSPECTION_INCOMPLETE/);
});
test("no old 5 appearance limit, no write route, strict admin read",()=>{
 const r=inspect(fixture(),"one","p",[]);assert.equal(r.protections.length,0);
 const route=readFileSync(new URL("../app/api/admin/player-individual-deletion/route.ts",import.meta.url),"utf8");
 assert.match(route,/await requireAdminApi\(request,true\)/);assert.match(route,/readOnly:true/);
 assert.doesNotMatch(route,/export (?:async )?function (?:POST|PATCH|DELETE|PUT)|\btx\.(?:set|update|delete|create)\(/);
});
