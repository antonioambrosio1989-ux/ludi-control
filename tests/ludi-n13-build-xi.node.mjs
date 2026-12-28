import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
const root = new URL("../", import.meta.url);
registerHooks({resolve(specifier,context,next) {
  if (specifier.startsWith("@/")) return next(new URL(specifier.slice(2)+(specifier.endsWith(".ts")?"":".ts"),root).href,context);
  return next(specifier,context);
}});
const { assertBuildXiCandidateSnapshot, assertBuildXiLineup, BUILD_XI_CONFIGURATION_ELIGIBILITY_RATE: rate } = await import("../src/services/games/voting/BuildXiRules.ts");
const { BUILD_XI_REQUIRED_ROLE_COUNTS } = await import("../src/types/GamesVoting.ts");
const read=p=>readFileSync(new URL(p,root),"utf8");
const candidates=Object.entries(BUILD_XI_REQUIRED_ROLE_COUNTS).flatMap(([role,count])=>Array.from({length:count},(_,i)=>({
 playerId:role+i, seasonPlayerId:"sp-"+role+i, teamId:"team", playerName:role+i,
 teamName:"Team", originalRole:role==="midfielder"?"Attaccante":"Difensore",
 buildXiRole:role, appearances:5, availableTeamMatches:10, appearanceRate:.5
})));
test("N13: 50 percent inclusivo e snapshot storico 60 percent invariato",()=>{
 assert.equal(rate,.5);
 assert.doesNotThrow(()=>assertBuildXiCandidateSnapshot(candidates,rate));
 assert.throws(()=>assertBuildXiCandidateSnapshot(candidates,.6),/INELIGIBLE/);
 assert.throws(()=>assertBuildXiCandidateSnapshot(candidates.map((c,i)=>i?c:{...c,appearances:4}),rate),/INELIGIBLE/);
});
test("N13: formazione usa il ruolo configurato, non quello anagrafico",()=>{
 const lineup={goalkeeperId:"goalkeeper0",defenderIds:["defender0","defender1","defender2"],midfielderIds:["midfielder0","midfielder1","midfielder2","midfielder3"],forwardIds:["forward0","forward1","forward2"]};
 assert.doesNotThrow(()=>assertBuildXiLineup(lineup,candidates));
 assert.throws(()=>assertBuildXiLineup({...lineup,defenderIds:["midfielder0","defender1","defender2"],midfielderIds:["defender0","midfielder1","midfielder2","midfielder3"]},candidates),/INVALID_LINEUP_ROLE/);
 const ui=read("components/games/voting/VotingGameScreen.tsx");
 assert.ok(ui.includes("candidate.buildXiRole === editing.role"));
 for (const name of ["player","candidate"]) assert.ok(ui.includes("BUILD_XI_ROLE_LABELS["+name+".buildXiRole]"));
 assert.ok(!ui.includes("candidate.originalRole")&&!ui.includes("player.originalRole"));
 assert.ok(read("components/players/FutPlayerCard.tsx").includes('return "CEN"'));
});
test("N13: soglia nuova scritta soltanto con configurazione; pubblicazione e invio usano snapshot",()=>{
 const s=read("src/server/games/voting/BuildXiServer.ts");
 assert.ok(s.includes('eligibilityRate: input.type === "build_xi" ? BUILD_XI_CONFIGURATION_ELIGIBILITY_RATE : ELIGIBILITY_RATE'));
 assert.ok(s.includes("eligibilityRate: BUILD_XI_CONFIGURATION_ELIGIBILITY_RATE,"));
 assert.ok(s.includes('!["setup", "ready"].includes(poll.status)'));
 assert.equal((s.match(/poll\.eligibilityRate \|\|/g)||[]).length,3);
 assert.ok(s.includes("almeno il 50%"));
});

test("N13: Excel include 5/10 e non 4/10; mantiene ruoli configurati",async()=>{
 const { meetsBuildXiAttendance } = await import("../src/services/games/voting/BuildXiExportEligibility.ts");
 assert.ok(meetsBuildXiAttendance(5,10,rate));
 assert.ok(!meetsBuildXiAttendance(4,10,rate));
 assert.ok(!meetsBuildXiAttendance(0,0,rate));
 const s=read("src/server/games/voting/BuildXiServer.ts");
 assert.ok(s.includes("meetsBuildXiAttendance(playerAppearances, played, BUILD_XI_CONFIGURATION_ELIGIBILITY_RATE)"));
 assert.ok(s.includes("configured.get(candidate.seasonPlayerId)"));
 assert.ok(s.includes("configuredRank(a)-configuredRank(b)"));
});
