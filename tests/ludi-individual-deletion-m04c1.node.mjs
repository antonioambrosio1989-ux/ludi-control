import test from "node:test";
import assert from "node:assert/strict";
import { evaluateIndividualPlayerDeletion as evaluate, matchesIndividualDeletionConfirmation as confirms } from "../src/services/player/IndividualPlayerDeletionPolicy.ts";
const stats={appearances:12,goals:8,assists:3,yellowCards:2,redCards:1};
const past={competitionId:"c",seasonId:"past",seasonLabel:"2013",state:"completed",hasReferences:true,teams:[],historicalTeamLabels:["Aston Villa"],stats};
const now={competitionId:"c",seasonId:"now",seasonLabel:"2026/27",state:"active",hasReferences:true,teams:[{teamId:"t",name:"Aston Villa"}],stats};
const member={competitionId:"c",playerId:"p",seasonId:"now",teamId:"t",teamName:"Aston Villa",phase:"regularSeason",rosterActive:true,teamActive:true};
const award={competitionId:"c",playerId:"p",seasonId:"past",seasonLabel:"2013",label:"Miglior portiere",source:"historical",status:"confirmed"};
const evidence=(patch={})=>({competitionId:"c",playerId:"p",currentSeasonId:null,noCurrentSeasonVerified:true,profile:{competitionId:"c",playerId:"p",name:"Antonio Ambrosio"},complete:true,unresolvedReferences:[],seasons:[past],memberships:[],recognitions:[],...patch});
test("B3 storico senza stagione attiva verificata (Premier)",()=>{
 const r=evaluate(evidence(),"definitive");assert.equal(r.classification,"B3");assert.equal(r.target,"competitionProfile");assert.equal(r.deletionAuthorized,false);assert.equal(r.currentParticipation,false);assert.equal(r.priorHistory,true);assert.equal(confirms(r,"ELIMINA","definitive"),true);
});
test("B3 mai per assenza di stagione dedotta o inventario incompleto",()=>{
 for(const patch of [{noCurrentSeasonVerified:undefined},{complete:false},{unresolvedReferences:["ID ambiguo"]},{currentSeasonId:""},{seasons:[past,now]},{seasons:[past,{...now,state:"draft"}]}])assert.equal(evaluate(evidence(patch),"definitive").classification,"REVIEW");
});
test("nessuna azione stagionale in competizione storica",()=>{
 const r=evaluate(evidence(),"season");assert.equal(r.classification,"NO_CURRENT_PARTICIPATION");assert.equal(r.target,null);assert.equal(confirms(r,"ELIMINA","season"),false);
});
test("premio certo prevale su anomalia statistica e stagione assente",()=>{
 const r=evaluate(evidence({complete:false,unresolvedReferences:["statistiche incomplete"],seasons:[{...past,stats:null}],recognitions:[award]}),"definitive");
 assert.equal(r.classification,"BLOCKED_AWARD");assert.match(r.message,/Miglior portiere \(2013\)/);assert.equal(r.totals,null);
});
test("protezione rosa certa anche con inventario parziale",()=>{
 const r=evaluate(evidence({currentSeasonId:"now",noCurrentSeasonVerified:undefined,seasons:[now,past],memberships:[member],complete:false,unresolvedReferences:["anomalie"],recognitions:[award]}),"season");
 assert.equal(r.classification,"BLOCKED_ACTIVE_ROSTER");assert.match(r.message,/Aston Villa/);
});
test("premio incerto resta review, premio certo non nascosto da altro premio incerto",()=>{
 const uncertain={...award,status:"unresolved"};
 assert.equal(evaluate(evidence({recognitions:[uncertain]}),"definitive").classification,"REVIEW");
 assert.equal(evaluate(evidence({recognitions:[uncertain,award]}),"definitive").classification,"BLOCKED_AWARD");
});
test("nessun falso id squadra storica; nome e totale ispezionabili",()=>{
 const r=evaluate(evidence({currentSeasonId:"now",noCurrentSeasonVerified:undefined,seasons:[past,now]}),"season");
 assert.equal(r.classification,"B2");assert.equal(r.target,"currentSeason");assert.deepEqual(r.career[0].teams,[]);assert.deepEqual(r.career[0].historicalTeamLabels,["Aston Villa"]);assert.equal(r.totals.appearances,24);assert.equal(r.inspectionWarnings.length,1);
});
test("dati incompleti non diventano zero e non sbloccano eliminazione",()=>{
 const r=evaluate(evidence({seasons:[{...past,stats:null}]}),"definitive");
 assert.equal(r.classification,"REVIEW");assert.equal(r.totals,null);assert.equal(r.career.length,1);assert.ok(r.inspectionWarnings.length>0);
});
test("contraddizioni e ambiti errati non producono un piano",()=>{
 for(const patch of [{currentSeasonId:"now",seasons:[now,past]},{seasons:[{...past,competitionId:"altro"}]},{seasons:[{...past,historicalTeamLabels:[""]}]},{recognitions:[{...award,competitionId:"altro"}]},{memberships:[{...member,playerId:"altro"}]}]) assert.equal(evaluate(evidence(patch),"definitive").classification,"REVIEW");
});
test("due stagioni attive anche senza riferimenti non diventano una sola",()=>{
 const r=evaluate(evidence({currentSeasonId:"now",noCurrentSeasonVerified:undefined,seasons:[now,{...now,seasonId:"second",hasReferences:false,teams:[],stats:null}]}),"season");
 assert.equal(r.classification,"REVIEW");
});
