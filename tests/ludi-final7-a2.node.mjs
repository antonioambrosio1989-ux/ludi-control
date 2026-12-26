import test from "node:test";
import assert from "node:assert/strict";
import {registerHooks} from "node:module";
registerHooks({resolve(s,c,n){
 if(s==="firebase-admin/firestore")return {url:"data:text/javascript,export const FieldValue={serverTimestamp:()=>42};",shortCircuit:true};
 if(s==="./PlayerWriteCoordination")return n(s+".ts",c);
 return n(s,c);
}});
const {acquireIndividualCooperativeDemoFence:acquire,assertIndividualLegacyGateRetired:retired,INDIVIDUAL_LEGACY_GATE:gate}=await import("../src/server/player/IndividualDeletionCooperativeFence.ts");
const {PLAYER_WRITE_MUTEX:mutex,acquirePlayerWriteLease,releasePlayerWriteLease}=await import("../src/server/player/PlayerWriteCoordination.ts");
const project="demo-ludi-individual-m04e2b2";
Object.assign(process.env,{NODE_ENV:"test",LUDI_M04E4B_ISOLATED:"1",LUDI_M04E3B_ISOLATED:"1",LUDI_M04E2B2_ISOLATED:"1",FIRESTORE_EMULATOR_HOST:"127.0.0.1:18780",GCLOUD_PROJECT:project,GOOGLE_CLOUD_PROJECT:project,FIREBASE_ADMIN_PROJECT_ID:project,NEXT_PUBLIC_FIREBASE_PROJECT_ID:project});
const payload={kind:"cleanup-autonomous-production-v1",version:"a12",database:"default",enabled:false};
function fake(){
 const data=new Map([["admins/admin",{active:true}],[gate,payload]]);
 const snap=p=>({exists:data.has(p),data:()=>data.get(p),get:k=>data.get(p)?.[k]});
 const query=(p,filters=[])=>({p,filters,limit(){return this},where(k,op,v){return query(p,[...filters,[k,op,v]])},doc:id=>p+"/"+id});
 const tx={get:async p=>typeof p==="string"?snap(p):{empty:![...data].some(([k,v])=>k.startsWith(p.p+"/")&&p.filters.every(([f,op,x])=>op==="in"?x.includes(v[f]):v[f]===x))},create(p,v){if(data.has(p))throw Error("EXISTS");data.set(p,v)},delete(p){data.delete(p)}};
 let tail=Promise.resolve(),count=0;
 const db={projectId:project,databaseId:"(default)",doc:p=>p,collection:query,runTransaction(work){count++;const result=tail.then(()=>work(tx));tail=result.catch(()=>{});return result}};
 return {db,data,count:()=>count};
}
test("gate disattivato con schema esatto",()=>{
 for(const bad of [null,{}, {...payload,enabled:true},{...payload,version:"wrong"},{...payload,extra:true}])assert.throws(()=>retired(bad),/A2_LEGACY_GATE_NOT_RETIRED/);
 assert.doesNotThrow(()=>retired(payload));
});
test("no scope produttivo e nessuna chiamata",async()=>{
 const {db,count}=fake();db.projectId="ludi-os";
 await assert.rejects(acquire(db,"admin","archive"),/A2_DEMO_ONLY/);assert.equal(count(),0);
});
test("gate e admin controllati nella transazione, senza mutex in caso di rifiuto",async()=>{
 const {db,data}=fake();data.delete(gate);
 await assert.rejects(acquire(db,"admin","archive"),/A2_LEGACY_GATE_NOT_RETIRED/);
 data.set(gate,payload);data.set("admins/admin",{active:false});
 await assert.rejects(acquire(db,"admin","archive"),/A2_ADMIN_REVOKED/);assert.equal(data.has(mutex),false);
});
test("lease attiva impedisce acquisizione; mutex protegge nuove lease",async()=>{
 const {db,data}=fake(),lease=await acquirePlayerWriteLease(db,"test");
 await assert.rejects(acquire(db,"admin","archive"),/Automatismi/);
 await releasePlayerWriteLease(db,lease);const token=await acquire(db,"admin","archive");
 assert.equal(data.get(mutex).token,token);
 await assert.rejects(acquirePlayerWriteLease(db,"test"),/PLAYER_MERGE_BUSY/);
 assert.deepEqual(data.get(gate),payload);
});
test("un unico proprietario; nessun rilascio implicito",async()=>{
 const {db,data}=fake();const r=await Promise.allSettled([acquire(db,"admin","archive"),acquire(db,"admin","restore")]);
 assert.equal(r.filter(x=>x.status==="fulfilled").length,1);
 assert.equal(data.get(mutex).token,r.find(x=>x.status==="fulfilled").value);
});
