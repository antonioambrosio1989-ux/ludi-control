import test from "node:test";
import assert from "node:assert/strict";
import {signIndividualTicket,readIndividualTicket} from "../src/server/player/IndividualDeletionRuntimeProtocol.ts";
import {dispatchIndividualAtomicCommit} from "../src/server/player/IndividualDeletionRuntimeTransaction.ts";
const secret="3c".repeat(32),now=1000000;
const ticket={schema:"M04E3A",kind:"delete",intent:{actorId:"admin",createdAtMs:now,expiresAtMs:now+600000},digest:"example"};
test("firma, attore, parola, scadenza e manomissione",()=>{
 const token=signIndividualTicket(ticket,secret);
 assert.deepEqual(readIndividualTicket(token,"admin","ELIMINA",now+1,secret),ticket);
 for(const args of [[token,"other","ELIMINA",now,secret],[token,"admin","elimina",now,secret],[token,"admin","ELIMINA",now+600000,secret],[token,"admin","ELIMINA",now,"4d".repeat(32)],[token.slice(0,-1)+(token.endsWith("0")?"1":"0"),"admin","ELIMINA",now,secret]])assert.throws(()=>readIndividualTicket(...args));
 const restore={...ticket,kind:"restore"};const r=signIndividualTicket(restore,secret);
 assert.throws(()=>readIndividualTicket(r,"admin","ELIMINA",now,secret));
 assert.deepEqual(readIndividualTicket(r,"admin","RIPRISTINA",now,secret),restore);
});
const deps=["gate","admins/admin","mutex"].map(name=>({name,updateTime:"x"}));
const writes=[{delete:"mutex",currentDocument:{updateTime:"x"}}];
function fixture(mode="ok"){
 const calls=[];
 return {calls,post:async (method,body)=>{
  calls.push(method);
  if(method==="beginTransaction")return {transaction:"tx"};
  if(method==="batchGet"){assert.equal(body.transaction,"tx");return deps.map(d=>({found:{...d,updateTime:mode==="stale"?"y":d.updateTime}}));}
  if(method==="rollback"){if(mode==="rollbackFail")throw Error("network");return {};}
  if(method==="commit"){assert.deepEqual(body,{transaction:"tx",writes});if(mode==="commitFail")throw Error("network");return {commitTime:"now",writeResults:mode==="incomplete"?[]:[{}]};}
 }};
}
test("commit atomico con dipendenze, nessun retry",async()=>{const f=fixture();assert.equal(await dispatchIndividualAtomicCommit(f.post,writes,deps),"COMMITTED");assert.deepEqual(f.calls,["beginTransaction","batchGet","commit"]);});
test("versione cambiata o scadenza: rollback senza commit",async()=>{for(const [mode,active] of [["stale",true],["ok",false]]){const f=fixture(mode);assert.equal(await dispatchIndividualAtomicCommit(f.post,writes,deps,()=>active),"REJECTED_BEFORE_COMMIT");assert.deepEqual(f.calls,["beginTransaction","batchGet","rollback"]);}});
test("risposta ambigua: nessun rollback, nessun nuovo commit",async()=>{for(const mode of ["commitFail","incomplete"]){const f=fixture(mode);assert.equal(await dispatchIndividualAtomicCommit(f.post,writes,deps),"UNKNOWN");assert.deepEqual(f.calls,["beginTransaction","batchGet","commit"]);}});
test("rollback incerto, nessuno sblocco autorizzato",async()=>{const f=fixture("rollbackFail");assert.equal(await dispatchIndividualAtomicCommit(f.post,writes,deps,()=>false),"UNKNOWN");assert.deepEqual(f.calls,["beginTransaction","batchGet","rollback"]);});
