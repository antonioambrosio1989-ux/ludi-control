import test from "node:test";
import assert from "node:assert/strict";
import {planMatchIdentityRecovery,recoveryFingerprint,assertRecoveredMatchReferences} from "../src/services/match/MatchIdentityRecovery.ts";
import {fixture} from "./ludi-m06-final2-fixture.mjs";
test("recupero conserva gol assist voti cartellini risultato e stato",()=>{
 const f=fixture();const p=planMatchIdentityRecovery(f.current,f.match,"synthetic",f.item);
 assert.deepEqual(p.data,f.after);assert.equal(p.version,3);assert.equal(p.identityRecovery.oldId,f.item.oldId);
 assert.equal(f.current.data.homePresentPlayerIds[0],f.item.oldId);
});
test("blocca versione, data, score, identita e riferimenti inattesi",()=>{
 const f=fixture();
 for(const [c,m,t,i] of [[{...f.current,version:3},f.match,"synthetic",f.item],[f.current,{...f.match,date:"2026-10-07"},"synthetic",f.item],[f.current,f.match,"changed",f.item],[{...f.current,data:{...f.current.data,homeScore:9}},f.match,"synthetic",f.item],[f.current,f.match,"synthetic",{...f.item,newId:"fake"}],[{...f.current,extra:f.item.oldId},f.match,"synthetic",f.item]]) assert.throws(()=>planMatchIdentityRecovery(c,m,t,i));
});
test("editor obsoleto e vecchio ID respinti; sostituzione manuale consentita",()=>{
 const f=fixture();const p=planMatchIdentityRecovery(f.current,f.match,"synthetic",f.item);const c={...f.current,...p};
 assert.throws(()=>assertRecoveredMatchReferences(c,p.data,undefined),/STALE_VERSION/);
 assert.throws(()=>assertRecoveredMatchReferences(c,f.current.data,3),/STALE_REPORT_PLAYER/);
 assert.doesNotThrow(()=>assertRecoveredMatchReferences(c,p.data,3));
 assert.doesNotThrow(()=>assertRecoveredMatchReferences(f.current,f.current.data,undefined));
});
