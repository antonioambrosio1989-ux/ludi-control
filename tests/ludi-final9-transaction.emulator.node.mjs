import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {dispatchIndividualAtomicCommit} from "../src/server/player/IndividualDeletionRuntimeTransaction.ts";
const e=process.env,project="demo-ludi-individual-m04e2b2";
assert.ok(e.NODE_ENV==="test"&&e.LUDI_M04E4B_ISOLATED==="1"&&e.LUDI_M04E3B_ISOLATED==="1"&&e.LUDI_M04E2B2_ISOLATED==="1"&&e.FIRESTORE_EMULATOR_HOST==="127.0.0.1:18780"&&e.GCLOUD_PROJECT===project&&e.GOOGLE_CLOUD_PROJECT===project&&e.FIREBASE_ADMIN_PROJECT_ID===project&&e.NEXT_PUBLIC_FIREBASE_PROJECT_ID===project&&!e.VERCEL&&!e.VERCEL_ENV&&!e.CLOUD_RUN_JOB&&!e.K_SERVICE&&!e.GOOGLE_APPLICATION_CREDENTIALS&&!e.FIREBASE_AUTH_EMULATOR_HOST);
const db="projects/"+project+"/databases/(default)/documents",url="http://127.0.0.1:18780/v1/"+db;
async function request(path,method,body){
 const res=await fetch(url+path,{method,headers:{"Content-Type":"application/json",Authorization:"Bearer owner"},redirect:"error",signal:AbortSignal.timeout(15000),...(body?{body:JSON.stringify(body)}:{})});
 if(!res.ok)throw Error("Demo HTTP "+res.status);
 const raw=await res.text();return raw?JSON.parse(raw):{};
}
const post=(m,b)=>request(":"+m,"POST",b);
async function fixture(){
 const root="/final9TransactionDemo/"+randomUUID();
 const paths=["gate","admin","mutex"].map(n=>root+"/dependencies/"+n);
 const docs=await Promise.all(paths.map(p=>request(p,"PATCH",{fields:{active:{booleanValue:true}}})));
 const deps=docs.map(d=>({name:d.name,updateTime:d.updateTime}));
 const archive=db+root+"/results/archive";
 const writes=[{update:{name:archive,fields:{created:{booleanValue:true}}},currentDocument:{exists:false}},{delete:deps[2].name,currentDocument:{updateTime:deps[2].updateTime}}];
 return {paths,deps,writes,root};
}
test("REST transazione emulator: commit e rimozione mutex nello stesso commit",async()=>{
 const f=await fixture();
 assert.equal(await dispatchIndividualAtomicCommit(post,f.writes,f.deps),"COMMITTED");
 assert.equal((await request(f.root+"/results/archive","GET")).fields.created.booleanValue,true);
 await assert.rejects(request(f.paths[2],"GET"),/404/);
});
test("REST transazione emulator: conflitto dipendenze, nessuna cancellazione né archivio",async()=>{
 const f=await fixture();
 await request(f.paths[0],"PATCH",{fields:{active:{booleanValue:false}}});
 assert.equal(await dispatchIndividualAtomicCommit(post,f.writes,f.deps),"REJECTED_BEFORE_COMMIT");
 await assert.rejects(request(f.root+"/results/archive","GET"),/404/);
 assert.equal((await request(f.paths[2],"GET")).fields.active.booleanValue,true);
});
