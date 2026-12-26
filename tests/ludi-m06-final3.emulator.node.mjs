import test from "node:test";
import assert from "node:assert/strict";
import {registerHooks} from "node:module";
import {createHash} from "node:crypto";
import {initializeApp,deleteApp} from "firebase-admin/app";
import {getFirestore} from "firebase-admin/firestore";
import {fixture} from "./ludi-m06-final2-fixture.mjs";
import {recoveryFingerprint} from "../src/services/match/MatchIdentityRecovery.ts";
const project="demo-ludi-m06-final3";
assert.equal(process.env.LUDI_M06_FINAL3_ISOLATED,"1");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST,"127.0.0.1:18780");
assert.equal(process.env.GCLOUD_PROJECT,project);
assert.equal(process.env.FIREBASE_ADMIN_PROJECT_ID,project);
assert.ok(!process.env.VERCEL&&!process.env.GOOGLE_APPLICATION_CREDENTIALS);
registerHooks({resolve(s,c,n){if(s.startsWith(".")&&!s.endsWith(".ts")&&/MatchIdentityRecoveryTransaction\.ts$/.test(c.parentURL??""))return n(s+".ts",c);return n(s,c);}});
const {executeMatchIdentityRecovery:run,M06_RUN_PATH}=await import("../src/server/player/MatchIdentityRecoveryTransaction.ts");
const app=initializeApp({projectId:project});
const db=getFirestore(app,"default");
const iso=t=>new Date(t.seconds*1000).toISOString().slice(0,19)+"."+String(t.nanoseconds).padStart(9,"0")+"Z";
test("FINAL3 servizio effettivo: preview, conflitti, nove revisioni e consenso idempotente",async()=>{
 try {
   await db.doc("admins/admin1").set({active:true});
   await db.doc("seasons/league-one_2026-27").set({status:"active"});
   const items=[];
   for(let n=1;n<=9;n++){
     const f=fixture(n),oldId="old"+Math.min(n,5),name="Demo "+Math.min(n,5),digest=createHash("sha256").update(JSON.stringify(["league-one",f.mid,oldId])).digest("hex");
     const newId=["__ludi_temp_lineup_guest__","team-a","recovered-"+digest,"Attaccante",name].map(encodeURIComponent).join("|");
     const remap=(obj,from,to)=>JSON.parse(JSON.stringify(obj).split(from).join(to));
     const data=remap(f.current.data,f.item.oldId,oldId);
     const after=remap(f.after,f.item.newId,newId);
     f.current.data=data;
     const ref=db.doc(f.item.path);
     await db.doc("matches/"+f.mid).set(f.match);
     await ref.set(f.current);
     await ref.collection("versions").doc("2").set({data,version:2});
     await db.doc("matchPublicationJobs/regular_"+f.mid).set({status:"completed",version:2,attempts:1,phase:"regular",matchId:f.mid,seasonId:f.item.seasonId});
     const version=await ref.collection("versions").doc("2").get();
     items.push({...f.item,oldId,newId,name,firstName:"Demo",lastName:String(Math.min(n,5)),beforeFingerprint:recoveryFingerprint(data),afterFingerprint:recoveryFingerprint(after),updateTime:iso((await ref.get()).updateTime),versions:[{id:"2",updateTime:iso(version.updateTime)}],versionCount:1,inactiveRosterIds:[]});
   }
   const digest=recoveryFingerprint(items);
   assert.equal((await run(db,items,"admin1","preview",digest)).status,"READY");
   assert.equal((await db.doc(M06_RUN_PATH).get()).exists,false);
   const p=db.doc("players/old1");await p.set({competitionId:"league-one"});
   await assert.rejects(run(db,items,"admin1","commit",digest),/PROFILE_CHANGED/);await p.delete();
   const job=db.doc("matchPublicationJobs/regular_demo9");await job.update({status:"pending"});
   await assert.rejects(run(db,items,"admin1","commit",digest));await job.update({status:"completed"});
   const stale=items.map((x,n)=>n===8?{...x,updateTime:"2025-01-01T00:00:00Z"}:x);
   await assert.rejects(run(db,stale,"admin1","commit",recoveryFingerprint(stale)),/STALE_REPORT/);
   for(const i of items){assert.equal((await db.doc(i.path).get()).get("version"),2);assert.equal((await db.doc(i.path+"/versions/3").get()).exists,false);}
   assert.equal((await run(db,items,"admin1","commit",digest)).status,"COMMITTED");
   for(const i of items){const r=await db.doc(i.path).get();assert.equal(r.get("version"),3);assert.equal(recoveryFingerprint(r.get("data")),i.afterFingerprint);assert.equal((await db.doc(i.path+"/versions/2").get()).get("version"),2);}
   assert.equal((await run(db,items,"admin1","commit",digest)).status,"ALREADY_COMMITTED");
 } finally {await db.terminate();await deleteApp(app);}
});
