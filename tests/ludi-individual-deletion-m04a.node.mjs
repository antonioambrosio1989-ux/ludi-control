import test from "node:test";
import assert from "node:assert/strict";
import { evaluateIndividualPlayerDeletion as evaluate, matchesIndividualDeletionConfirmation as confirms } from "../src/services/player/IndividualPlayerDeletionPolicy.ts";
const stats = { appearances: 12, goals: 8, assists: 3, yellowCards: 2, redCards: 1 };
const current = { competitionId:"c", seasonId:"now", seasonLabel:"2026/27", state:"active", hasReferences:true, teams:[{teamId:"t",name:"Aston Villa"}], stats };
const prior = { ...current, seasonId:"past", seasonLabel:"2013", state:"completed" };
const empty = { ...current, hasReferences:false, teams:[], stats:null };
const member = { competitionId:"c", playerId:"p", seasonId:"now", teamId:"t", teamName:"Aston Villa", phase:"regularSeason", rosterActive:true, teamActive:true };
const prize = { competitionId:"c", playerId:"p", seasonId:"past", seasonLabel:"2013", label:"Miglior portiere", source:"historical", status:"confirmed" };
const evidence = (patch={}) => ({ competitionId:"c", currentSeasonId:"now", playerId:"p", profile:{ competitionId:"c",playerId:"p",name:"Antonio Ambrosio" }, complete:true, unresolvedReferences:[], seasons:[current], memberships:[], recognitions:[], ...patch });
test("B1: svincolato anche con oltre cinque presenze e cartellini", () => {
  const r=evaluate(evidence(),"season"); assert.equal(r.classification,"B1"); assert.equal(r.target,"competitionProfile"); assert.deepEqual(r.totals,stats); assert.equal(r.deletionAuthorized,false);
});
test("A: rosa attiva, nome e squadra", () => {
  const r=evaluate(evidence({memberships:[member]}),"season"); assert.equal(r.classification,"BLOCKED_ACTIVE_ROSTER"); assert.match(r.message,/Antonio Ambrosio.*Aston Villa/); assert.equal(r.target,null);
});
test("A: finale attiva blocca; squadra ritirata o svincolo non bloccano", () => {
  assert.equal(evaluate(evidence({memberships:[{...member,phase:"finalStage"}]}),"season").classification,"BLOCKED_ACTIVE_ROSTER");
  for (const patch of [{teamActive:false},{rosterActive:false}]) assert.equal(evaluate(evidence({memberships:[{...member,...patch}]}),"season").classification,"B1");
});
test("B2 conserva storico e rimuove solo stagione corrente", () => {
  const r=evaluate(evidence({seasons:[current,prior]}),"season"); assert.equal(r.classification,"B2"); assert.equal(r.target,"currentSeason"); assert.equal(r.totals.appearances,24);
});
test("B3 non disponibile finche esistono riferimenti correnti", () => {
  assert.equal(evaluate(evidence({seasons:[current,prior]}),"definitive").classification,"BLOCKED_CURRENT_SEASON");
});
test("B3 disponibile solo dopo rimozione corrente o mai partecipato", () => {
  const e=evidence({seasons:[empty,prior]});
  assert.equal(evaluate(e,"season").classification,"NO_CURRENT_PARTICIPATION");
  assert.equal(evaluate(e,"definitive").classification,"B3");
});
test("storico anche senza presenze; rosa storica non blocca", () => {
  const zero=Object.fromEntries(Object.keys(stats).map(k=>[k,0]));
  const e=evidence({seasons:[current,{...prior,stats:zero}],memberships:[{...member,seasonId:"past"}]});
  assert.equal(evaluate(e,"season").classification,"B2");
});
test("premi confermati bloccano entrambi i modi; premio e anno nel messaggio", () => {
  for (const mode of ["season","definitive"]) {
    const r=evaluate(evidence({recognitions:[prize]}),mode); assert.equal(r.classification,"BLOCKED_AWARD"); assert.match(r.message,/Miglior portiere \(2013\)/);
  }
});
test("MOTM/POTW e riconoscimenti mensili o stagionali protetti", () => {
  for (const source of ["match","weekly","monthly","seasonal"]) assert.equal(evaluate(evidence({recognitions:[{...prize,source}]}),"season").classification,"BLOCKED_AWARD");
});
test("nomi simili e prove discordanti: non autorizza", () => {
  for (const patch of [{complete:false},{unresolvedReferences:["ID in altra competizione"]},{recognitions:[{...prize,status:"unresolved"}]},{profile:null},{profile:{competitionId:"other",playerId:"p",name:"Antonio Ambrosio"}}]) assert.equal(evaluate(evidence(patch),"season").classification,"REVIEW");
});
test("non accetta documenti estranei, duplicati o incoerenti", () => {
  for (const patch of [{seasons:[current,{...prior,competitionId:"other"}]},{seasons:[current,current]},{memberships:[{...member,playerId:"altro"}]},{recognitions:[{...prize,competitionId:"other"}]},{seasons:[{...current,state:"completed"}]},{seasons:[current,{...prior,state:"draft"}]}]) assert.equal(evaluate(evidence(patch),"season").classification,"REVIEW");
});
test("totali incompleti o non validi non autorizzano", () => {
  for (const s of [null,{...stats,goals:-1},{...stats,assists:1.5}]) assert.equal(evaluate(evidence({seasons:[{...current,stats:s}]}),"season").classification,"REVIEW");
});
test("conferma esatta vincolata al modo; mai autorizzazione di scrittura", () => {
  const r=evaluate(evidence(),"season");
  assert.equal(confirms(r,"ELIMINA","season"),true);
  for (const word of ["elimina"," ELIMINA","ELIMINA ",""]) assert.equal(confirms(r,word,"season"),false);
  assert.equal(confirms(r,"ELIMINA","definitive"),false);
  assert.equal(confirms(evaluate(evidence({memberships:[member]}),"season"),"ELIMINA","season"),false);
  assert.equal(r.deletionAuthorized,false);
});
test("anteprima non modifica evidenze", () => {
  const e=evidence({seasons:[current,prior]}); const before=JSON.stringify(e); evaluate(e,"season"); assert.equal(JSON.stringify(e),before);
});
