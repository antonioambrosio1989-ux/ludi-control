import test from "node:test";
import assert from "node:assert/strict";
import {initializeApp,deleteApp} from "firebase-admin/app";
import {getFirestore,FieldValue} from "firebase-admin/firestore";
import {fixture} from "./ludi-m06-final2-fixture.mjs";
import {planMatchIdentityRecovery} from "../src/services/match/MatchIdentityRecovery.ts";
const projectId="demo-ludi-m06-final2";
assert.equal(process.env.LUDI_M06_FINAL2_ISOLATED,"1");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST,"127.0.0.1:18780");
assert.equal(process.env.GCLOUD_PROJECT,projectId);
assert.equal(process.env.FIREBASE_ADMIN_PROJECT_ID,projectId);
assert.ok(!process.env.VERCEL && !process.env.GOOGLE_APPLICATION_CREDENTIALS);
const app=initializeApp({projectId});
const db=getFirestore(app,"default");
const stamp=t=>t.seconds+":"+t.nanoseconds;
async function execute(items) {
 assert.equal(items.length,9);assert.equal(new Set(items.map(i=>i.path)).size,9);
 return db.runTransaction(async tx=>{
  const writes=[];
  for(const item of items) {
   const ref=db.doc(item.path),mid=ref.id,job=db.doc("matchPublicationJobs/regular_"+mid);
   const previous=ref.collection("versions").doc(String(item.version)),next=ref.collection("versions").doc(String(item.version+1));
   const [r,m,s,j,p,v]=await tx.getAll(ref,db.doc("matches/"+mid),db.doc("seasons/"+item.seasonId),job,previous,next);
   assert.equal(s.get("status"),"active");assert.ok(!v.exists);
   if(j.exists) {assert.equal(j.get("status"),"completed");assert.equal(j.get("version"),item.version);}
   const current=r.data(),plan=planMatchIdentityRecovery(current,m.data(),stamp(r.updateTime),item);
   if(p.exists) assert.deepEqual(p.get("data"),current.data);
   writes.push({ref,job,j,previous,p,next,current,plan,mid,item});
  }
  for(const w of writes) {
   const {ref,job,j,previous,p,next,current,plan,mid,item}=w;
   const common={matchId:mid,seasonId:item.seasonId,publishedAt:current.publishedAt??null};
   if(!p.exists)tx.create(previous,{...common,version:item.version,data:current.data,revisionKind:"identity-baseline"});
   tx.create(next,{...common,...plan,revisionKind:"identity-recovery",revisedAt:FieldValue.serverTimestamp()});
   tx.update(ref,{...plan,updatedAt:FieldValue.serverTimestamp()});
   if(j.exists)tx.update(job,{version:plan.version,updatedAt:FieldValue.serverTimestamp()});
  }
 });
}
test("nove revisioni atomiche, conflitto non modifica nessuna gara, job non riavviato",async()=>{
 try {
  await db.doc("seasons/league-one_2026-27").set({status:"active"});
  const items=[];
  for(let n=1;n<=9;n++) {
   const f=fixture(n),ref=db.doc(f.item.path);
   await db.doc("matches/"+f.mid).set(f.match);
   await ref.set(f.current);
   await db.doc("matchPublicationJobs/regular_"+f.mid).set({status:"completed",version:2,attempts:1});
   f.item.updateTime=stamp((await ref.get()).updateTime);
   items.push(f.item);
  }
  await assert.rejects(execute(items.map((i,n)=>n===8?{...i,updateTime:"stale"}:i)));
  for(const i of items){assert.equal((await db.doc(i.path).get()).get("version"),2);assert.equal((await db.doc(i.path+"/versions/3").get()).exists,false);}
  await execute(items);
  for(const i of items){
   const r=await db.doc(i.path).get(),job=await db.doc("matchPublicationJobs/regular_"+r.id).get();
   assert.equal(r.get("version"),3);assert.equal(r.get("identityRecovery.oldId"),i.oldId);assert.equal(r.get("assistReview.state"),"completed");
   assert.equal((await db.doc(i.path+"/versions/2").get()).get("version"),2);
   assert.equal((await db.doc(i.path+"/versions/3").get()).get("revisionKind"),"identity-recovery");
   assert.equal(job.get("status"),"completed");assert.equal(job.get("attempts"),1);assert.equal(job.get("version"),3);
  }
  await assert.rejects(execute(items));
 } finally {await db.terminate();await deleteApp(app);}
});
