import { beforeAll, afterAll, test, expect } from "vitest";
import { initializeApp, deleteApp, type App } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { randomUUID } from "node:crypto";
import { DEMO_PROJECT } from "../src/services/player/playerMergeSafety";
import { enqueueCleanupRequest, getCleanupRequest, processCleanupRequest, dispatchFixedCleanupRequest, processFixedCleanupExecution } from "../src/server/player/PlayerCleanupAutonomousDispatch";
import { AUTONOMOUS_JOBS, getStoredJob } from "../src/server/player/PlayerCleanupAutonomousJobs";
import { FINAL_EPOCH_PATH } from "../src/server/player/PlayerCleanupMaintenance";
import { PLAYER_WRITE_MUTEX } from "../src/server/player/PlayerWriteCoordination";
import { confirmStoredJob } from "../src/server/player/PlayerCleanupAutonomousStored";
import { fixture, competition } from "./player-cleanup-e7-fixture";

let db:Firestore,app:App;
beforeAll(async()=>{
 if(process.env.LUDI_CLEANUP_AUTONOMOUS_REHEARSAL!=="1" ||
    process.env.GCLOUD_PROJECT!==DEMO_PROJECT || process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:8188" ||
    process.env.FIREBASE_AUTH_EMULATOR_HOST!=="127.0.0.1:9198" || process.env.NODE_ENV!=="test")
    throw Error("A10 LOCAL REHEARSAL ONLY");
 app=initializeApp({projectId:DEMO_PROJECT},"cleanup-a10");db=getFirestore(app,"default");
 expect(await db.listCollections()).toHaveLength(0);
 await db.doc(FINAL_EPOCH_PATH).create({kind:"cleanup-public-epoch-v1",epoch:1});
 await db.doc("admins/alice").create({active:true});
 await db.doc("admins/bob").create({active:true});
});
afterAll(async()=>{if(db)await db.terminate();if(app)await deleteApp(app);});
async function seed(tag:string){
 const original=fixture(tag);
 const x=JSON.parse(JSON.stringify(original).replaceAll("cleanup-e4-fixture-","cleanup-rehearsal-")) as typeof original;
 for(const row of x.rows){
  delete row.data.syntheticCleanupFixture;
  if(row.path.startsWith("seasonPlayerKeys/"))
   row.path="seasonPlayerKeys/sp_"+Buffer.from(JSON.stringify([row.data.seasonId,row.data.playerId])).toString("base64url");
 }
 const batch=db.batch();
 for(const row of x.rows)batch.create(db.doc(row.path),row.data);
 await batch.commit();
 return x;
}
const epoch=async()=> (await db.doc(FINAL_EPOCH_PATH).get()).get("epoch");
const locked=async()=> (await db.doc(PLAYER_WRITE_MUTEX).get()).exists;

const name=(tag:string)=>"ludi-cleanup-autonomous-a10-"+tag;
const command=(x:Awaited<ReturnType<typeof seed>>,action:"archive"|"restore"="archive")=>
 ({phase:"prepare" as const,action,competitionId:competition,playerIds:[x.a,x.b]});
test("fixed execution binds exactly one request; full archive and restore with no legacy bypass",async()=>{
 const x=await seed("a10-roundtrip"),id=randomUUID(),e=await epoch();
 let launches=0;
 const input=command(x);
 const a=await dispatchFixedCleanupRequest(db,"alice",id,input,async()=>{launches++;return name("prep1");});
 expect(a.launchState).toBe("bound");
 await expect(processCleanupRequest(db,id,"prepare")).rejects.toThrow("DISPATCH_EXECUTION_MISMATCH");
 await expect(enqueueCleanupRequest(db,"alice",id,input)).rejects.toThrow("DISPATCH_TRANSPORT_MISMATCH");
 await dispatchFixedCleanupRequest(db,"alice",id,input,async()=>{launches++;return name("never");});
 expect(launches).toBe(1);
 await expect(processFixedCleanupExecution(db,name("wrong"),0)).rejects.toThrow("DISPATCH_EXECUTION_UNBOUND");
 const p=await processFixedCleanupExecution(db,name("prep1"),0);
 expect(p.status).toBe("succeeded");expect(await epoch()).toBe(e);
 const {job}=await getStoredJob(db,"alice",id);
 await expect(dispatchFixedCleanupRequest(db,"alice",id,{phase:"execute",planDigest:job.planDigest},async()=>name("noexe"))).rejects.toThrow("JOB_INVALID_STATE");
 await confirmStoredJob(db,"alice",id,job.planDigest);
 await dispatchFixedCleanupRequest(db,"alice",id,{phase:"execute",planDigest:job.planDigest},async()=>name("exec1"));
 const done=await processFixedCleanupExecution(db,name("exec1"),0);
 expect(done.result?.status).toBe("committed");expect(await epoch()).toBe(e+1);
 expect(await processFixedCleanupExecution(db,name("exec1"),0)).toEqual(done);
 for(const p of [x.a,x.b])expect((await db.doc("players/"+p).get()).exists).toBe(false);
 const rid=randomUUID();
 await dispatchFixedCleanupRequest(db,"alice",rid,command(x,"restore"),async()=>name("prep2"));
 const restore=await processFixedCleanupExecution(db,name("prep2"),0);
 await confirmStoredJob(db,"alice",rid,restore.result!.planDigest);
 await dispatchFixedCleanupRequest(db,"alice",rid,{phase:"execute",planDigest:restore.result!.planDigest},async()=>name("exec2"));
 expect((await processFixedCleanupExecution(db,name("exec2"),0)).result?.status).toBe("committed");
 expect(await epoch()).toBe(e+2);expect(await locked()).toBe(false);
 for(const row of x.rows)expect((await db.doc(row.path).get()).data()).toEqual(row.data);
});
test("lost launch response leaves a permanent reservation; cannot replay or consume with another execution",async()=>{
 const x=await seed("a10-lost"),id=randomUUID(),e=await epoch(),input=command(x);
 let calls=0;
 await expect(dispatchFixedCleanupRequest(db,"alice",id,input,async()=>{calls++;throw Error("lost");})).rejects.toThrow("lost");
 expect((await getCleanupRequest(db,"alice",id,"prepare")).launchState).toBe("reserved");
 await dispatchFixedCleanupRequest(db,"alice",id,input,async()=>{calls++;return name("retry1");});
 expect(calls).toBe(1);
 await expect(processCleanupRequest(db,id,"prepare")).rejects.toThrow("DISPATCH_EXECUTION_MISMATCH");
 await expect(processFixedCleanupExecution(db,name("retry1"),0)).rejects.toThrow("DISPATCH_EXECUTION_UNBOUND");
 expect((await db.collection(AUTONOMOUS_JOBS).doc(id).get()).exists).toBe(false);
 expect(await epoch()).toBe(e);
});
test("concurrent launch reservations and early execution; duplicate binding fails closed",async()=>{
 const x=await seed("a10-race"),id=randomUUID(),input=command(x);
 let calls=0,worker:ReturnType<typeof processFixedCleanupExecution>|undefined;
 const launch=async()=>{calls++;worker=processFixedCleanupExecution(db,name("race1"),15000);void worker.catch(()=>{});return name("race1");};
 await Promise.all([dispatchFixedCleanupRequest(db,"alice",id,input,launch),dispatchFixedCleanupRequest(db,"alice",id,input,launch)]);
 expect(calls).toBe(1);
 expect((await worker!)?.status).toBe("succeeded");
 const other=randomUUID();
 await expect(dispatchFixedCleanupRequest(db,"alice",other,input,async()=>name("race1"))).rejects.toThrow("DISPATCH_EXECUTION_ALREADY_BOUND");
 expect((await getCleanupRequest(db,"alice",other,"prepare")).launchState).toBe("reserved");
 expect((await db.collection(AUTONOMOUS_JOBS).doc(other).get()).exists).toBe(false);
 await expect(dispatchFixedCleanupRequest(db,"bob",id,input,async()=>name("other"))).rejects.toThrow("JOB_FORBIDDEN");
});
test("revoked administrator cannot claim a correctly bound request",async()=>{
 const x=await seed("a10-revoke"),id=randomUUID(),e=await epoch();
 await dispatchFixedCleanupRequest(db,"alice",id,command(x),async()=>name("revok"));
 await db.doc("admins/alice").update({active:false});
 try{await expect(processFixedCleanupExecution(db,name("revok"),0)).rejects.toThrow("JOB_FORBIDDEN");}
 finally{await db.doc("admins/alice").update({active:true});}
 expect(await epoch()).toBe(e);
 expect((await db.collection(AUTONOMOUS_JOBS).doc(id).get()).exists).toBe(false);
});
