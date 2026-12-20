import { beforeAll, afterAll, test, expect } from "vitest";
import { initializeApp, deleteApp, type App } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { randomUUID } from "node:crypto";
import { DEMO_PROJECT } from "../src/services/player/playerMergeSafety";
import { prepareArchiveJob, runArchiveJob } from "../src/server/player/PlayerCleanupAutonomousArchive";
import { prepareRestoreJob, runRestoreJob } from "../src/server/player/PlayerCleanupAutonomousRestore";
import { confirmJob, getJob, claimBoundJob, beginMutation, markReviewRequired, recoverInterruptedJob, type JobBinding } from "../src/server/player/PlayerCleanupAutonomousJobs";
import { archiveFinalForJob, restoreFinalForJob, FINAL_EPOCH_PATH } from "../src/server/player/PlayerCleanupMaintenance";
import { acquirePlayerWriteLease, releasePlayerWriteLease, PLAYER_WRITE_MUTEX } from "../src/server/player/PlayerWriteCoordination";
import { fixture, competition } from "./player-cleanup-e7-fixture";

let db:Firestore,app:App;
beforeAll(async()=>{
 if(process.env.GCLOUD_PROJECT!==DEMO_PROJECT || process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:8188" ||
    process.env.FIREBASE_AUTH_EMULATOR_HOST!=="127.0.0.1:9198" || process.env.NODE_ENV!=="test" ||
    process.env.LUDI_CLEANUP_AUTONOMOUS_DEMO!=="1" || process.env.LUDI_CLEANUP_FINAL_DEMO!=="1" ||
    process.env.LUDI_PLAYER_MERGE_ENABLED!=="true" || process.env.LUDI_PLAYER_MERGE_V3_DEMO!=="true")throw Error("A3C DEMO ONLY");
 app=initializeApp({projectId:DEMO_PROJECT},"cleanup-a3c");db=getFirestore(app,"default");
 expect(await db.listCollections()).toHaveLength(0);
 await db.doc(FINAL_EPOCH_PATH).create({kind:"cleanup-public-epoch-v1",epoch:1});
 await db.doc("admins/alice").create({active:true});
 await db.doc("admins/bob").create({active:true});
});
afterAll(async()=>{if(db)await db.terminate();if(app)await deleteApp(app);});
async function queued(tag:string){
 const x=fixture(tag),batch=db.batch(),id=randomUUID(),ids=[x.a,x.b];
 for(const r of x.rows)batch.create(db.doc(r.path),r.data);
 await batch.commit();
 const {plan}=await prepareArchiveJob(db,"alice",id,competition,ids);
 const input:JobBinding={action:"archive",competitionId:competition,playerIds:ids,planDigest:plan.digest};
 await confirmJob(db,"alice",id,input);
 return {x,id,ids,input,plan};
}
const epoch=async()=> (await db.doc(FINAL_EPOCH_PATH).get()).get("epoch");
const locked=async()=> (await db.doc(PLAYER_WRITE_MUTEX).get()).exists;
test("owner can recover a claimed job without token; old worker fenced out; retry is harmless",async()=>{
 const {x,id,input,plan}=await queued("a3c-claim");
 const e=await epoch(),{token}=await claimBoundJob(db,"alice",id,input);
 expect(await locked()).toBe(true);
 await expect(recoverInterruptedJob(db,"bob",id,input)).rejects.toThrow("JOB_FORBIDDEN");
 await expect(recoverInterruptedJob(db,"alice",id,{...input,planDigest:"b".repeat(64)})).rejects.toThrow("JOB_BINDING_MISMATCH");
 const result=await recoverInterruptedJob(db,"alice",id,input);
 expect(result.status).toBe("recovered_without_commit");
 expect(result).not.toHaveProperty("recoveryWitness");expect(result).not.toHaveProperty("workerToken");
 expect(await recoverInterruptedJob(db,"alice",id,input)).toEqual(result);
 expect(await locked()).toBe(false);
 await expect(beginMutation(db,id,token)).rejects.toThrow("JOB_INVALID_STATE");
 await expect(archiveFinalForJob(db,id,token,competition,input.playerIds,input.planDigest)).rejects.toThrow("JOB_INVALID_STATE");
 expect((await db.doc("playerCleanupFinalAudits/"+plan.batchId).get()).exists).toBe(false);
 for(const r of x.rows)expect((await db.doc(r.path).get()).data()).toEqual(r.data);
 expect(await epoch()).toBe(e);
 const lease=await acquirePlayerWriteLease(db,"lineup");await releasePlayerWriteLease(db,lease);
});
test("stale plan enters review; explicit recovery frees only mutex, retains all data",async()=>{
 const {x,id,input,plan}=await queued("a3c-review");
 const e=await epoch();
 await db.doc("players/"+x.a).update({firstName:"Changed after confirmation"});
 await expect(runArchiveJob(db,"alice",id,input)).rejects.toThrow("FINAL_PLAN_CHANGED");
 expect((await getJob(db,"alice",id)).status).toBe("review_required");
 expect((await recoverInterruptedJob(db,"alice",id,input)).status).toBe("recovered_without_commit");
 expect(await locked()).toBe(false);expect(await epoch()).toBe(e);
 expect((await db.doc("players/"+x.a).get()).get("firstName")).toBe("Changed after confirmation");
 expect((await db.doc("players/"+x.b).get()).exists).toBe(true);
 expect((await db.doc("playerCleanupFinalAudits/"+plan.batchId).get()).exists).toBe(false);
});
test("actual archive transaction and recovery race: exactly one terminal outcome",async()=>{
 const {x,id,input,plan}=await queued("a3c-race");
 const e=await epoch(),{token}=await claimBoundJob(db,"alice",id,input);
 await beginMutation(db,id,token);
 const [worker,recovery]=await Promise.allSettled([
  archiveFinalForJob(db,id,token,competition,input.playerIds,input.planDigest),
  recoverInterruptedJob(db,"alice",id,input)
 ]);
 // Recovery may encounter contention; the durable record is authoritative.
 const result=await getJob(db,"alice",id);
 expect(await locked()).toBe(false);
 if(result.status==="committed"){
  expect(worker.status).toBe("fulfilled");
  expect(await epoch()).toBe(e+1);
  expect((await db.doc("players/"+x.a).get()).exists).toBe(false);
  expect((await db.doc("playerCleanupFinalAudits/"+plan.batchId).get()).get("status")).toBe("completed");
 }else{
  expect(result.status).toBe("recovered_without_commit");
  expect(recovery.status).toBe("fulfilled");expect(worker.status).toBe("rejected");
  expect(await epoch()).toBe(e);
  for(const r of x.rows)expect((await db.doc(r.path).get()).data()).toEqual(r.data);
 }
 expect(await recoverInterruptedJob(db,"alice",id,input)).toEqual(result);
});
test("interrupted restore is fenced; a new confirmed restore can complete; old recovery cannot unlock a later job",async()=>{
 const {x,id,ids,input}=await queued("a3c-restore");
 const archived=await runArchiveJob(db,"alice",id,input);
 expect(archived.status).toBe("committed");
 const e=await epoch(),rid=randomUUID();
 const {plan}=await prepareRestoreJob(db,"alice",rid,competition,ids);
 const restore:JobBinding={action:"restore",competitionId:competition,playerIds:ids,planDigest:plan.digest};
 await confirmJob(db,"alice",rid,restore);
 const {token}=await claimBoundJob(db,"alice",rid,restore);
 await beginMutation(db,rid,token);
 await markReviewRequired(db,rid,token);
 expect((await recoverInterruptedJob(db,"alice",rid,restore)).status).toBe("recovered_without_commit");
 expect(await epoch()).toBe(e);
 expect((await db.doc("players/"+x.a).get()).exists).toBe(false);
 await expect(restoreFinalForJob(db,rid,token,competition,ids,plan.digest)).rejects.toThrow("JOB_INVALID_STATE");
 const rid2=randomUUID(),second=await prepareRestoreJob(db,"alice",rid2,competition,ids);
 const r2={...restore,planDigest:second.plan.digest};
 await confirmJob(db,"alice",rid2,r2);
 const next=await claimBoundJob(db,"alice",rid2,r2);
 expect((await recoverInterruptedJob(db,"alice",id,input)).status).toBe("committed");
 expect((await recoverInterruptedJob(db,"alice",rid,restore)).status).toBe("recovered_without_commit");
 expect((await db.doc(PLAYER_WRITE_MUTEX).get()).get("jobId")).toBe(rid2);
 await beginMutation(db,rid2,next.token);
 await restoreFinalForJob(db,rid2,next.token,competition,ids,r2.planDigest);
 expect((await getJob(db,"alice",rid2)).status).toBe("committed");
 expect(await epoch()).toBe(e+1);expect(await locked()).toBe(false);
 for(const r of x.rows)expect((await db.doc(r.path).get()).data()).toEqual(r.data);
});
test("unexpected epoch change refuses recovery and preserves lock; no data write",async()=>{
 const {x,id,input,plan}=await queued("a3c-conflict");
 const {token}=await claimBoundJob(db,"alice",id,input);
 await beginMutation(db,id,token);
 const e=await epoch();
 await db.doc(FINAL_EPOCH_PATH).update({epoch:e+1});
 await expect(recoverInterruptedJob(db,"alice",id,input)).rejects.toThrow("JOB_RECOVERY_WITNESS_CHANGED");
 await expect(archiveFinalForJob(db,id,token,competition,input.playerIds,input.planDigest)).rejects.toThrow("JOB_RECOVERY_WITNESS_CHANGED");
 expect(await locked()).toBe(true);
 expect((await db.doc(PLAYER_WRITE_MUTEX).get()).get("jobId")).toBe(id);
 expect((await getJob(db,"alice",id)).status).toBe("mutation_started");
 expect((await db.doc("players/"+x.a).get()).exists).toBe(true);
 expect((await db.doc("playerCleanupFinalAudits/"+plan.batchId).get()).exists).toBe(false);
 await expect(acquirePlayerWriteLease(db,"quiz")).rejects.toThrow();
 // No manual unlock: this dedicated emulator is destroyed.
});
