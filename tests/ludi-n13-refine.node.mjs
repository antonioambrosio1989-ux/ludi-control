import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildXiCardName, buildXiNameFields, withLegacyBuildXiName, formatBuildXiAverageVote } from "../src/services/games/voting/BuildXiPresentation.ts";
const read = p => readFileSync(new URL("../"+p,import.meta.url),"utf8");
const sample = { playerId:"one",seasonPlayerId:"s",teamId:"t",playerName:"Mario De Rosa",buildXiRole:"midfielder",averageVote:7.25 };
test("cognomi composti e nomi multipli restano integri",()=>{
 assert.deepEqual(buildXiNameFields({firstName:" Maria   Luisa ",lastName:" DI MATTEO "}),{firstName:"Maria Luisa",lastName:"DI MATTEO"});
 assert.equal(buildXiCardName({...sample,lastName:"De Rosa"}),"De Rosa");
 assert.equal(buildXiCardName({...sample,lastName:"DI MATTEO"}),"DI MATTEO");
 assert.equal(buildXiCardName(sample),"Mario De Rosa");
});
test("snapshot storico: arricchimento per profilo concordante, senza mutazione",()=>{
 const copy=withLegacyBuildXiName(sample,{firstName:"Mario",lastName:"DE ROSA"});
 assert.equal(buildXiCardName(copy),"DE ROSA");
 assert.equal(copy.averageVote,7.25);assert.equal(copy.buildXiRole,"midfielder");
 assert.equal(sample.lastName,undefined);
 assert.equal(withLegacyBuildXiName(sample,{firstName:"Marco",lastName:"De Rosa"}),sample);
 assert.equal(withLegacyBuildXiName(sample,undefined),sample);
});
test("media voto italiana, zero reale, assenza non inventata",()=>{
 assert.equal(formatBuildXiAverageVote(7.25),"7,25");
 assert.equal(formatBuildXiAverageVote(0),"0,00");
 for(const v of [undefined,null,NaN,Infinity,"7"]) assert.equal(formatBuildXiAverageVote(v),"—");
});
test("UI: nome corretto in entrambi i punti, card responsiva e media prima del nome",()=>{
 const s=read("components/games/voting/VotingGameScreen.tsx");
 assert.ok(s.includes("playerName={buildXiCardName(player)}"));
 assert.ok(s.includes("playerName={buildXiCardName(candidate)}"));
 assert.ok(!s.includes("max-w-[78px]"));
 assert.ok(s.includes("row.count === 4 ? 124 : 140"));
 assert.ok(s.indexOf("formatBuildXiAverageVote(candidate.averageVote)")<s.indexOf("candidate.playerName",s.indexOf("formatBuildXiAverageVote(candidate.averageVote)")));
});
test("Excel: nome e cognome distinti, ruolo E; import ancorato ID e intestazione",()=>{
 const s=read("src/server/games/voting/BuildXiServer.ts");
 assert.ok(s.includes('"Nome", "Cognome", "Squadra", "Ruolo giocatore", "Ruolo BUILD XI"'));
 assert.ok(s.includes("Compila soltanto la colonna E"));
 assert.ok(s.includes('eligibleBySeasonPlayerId.get(seasonPlayerId)'));
 assert.ok(s.includes('parseBuildXiRole(row["Ruolo BUILD XI"])'));
 assert.ok(s.includes('fieldMask: ["firstName", "lastName"]'));
 assert.ok(s.includes("await enrichLegacyBuildXiNames(storedCandidates)"));
});
