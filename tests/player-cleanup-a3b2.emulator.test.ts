import { beforeAll, afterAll, test, expect } from "vitest";
import { initializeApp, deleteApp, type App } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { randomUUID } from "node:crypto";
import { DEMO_PROJECT } from "../src/services/player/playerMergeSafety";
import { prepareArchiveJob, runArchiveJob } from "../src/server/player/PlayerCleanupAutonomousArchive";
import { prepareRestoreJob, runRestoreJob } from "../src/server/player/PlayerCleanupAutonomousRestore";
import { confirmJob, getJob, type JobBinding } from "../src/server/player/PlayerCleanupAutonomousJobs";
import { restoreFinalForJob, FINAL_EPOCH_PATH } from "../src/server/player/PlayerCleanupMaintenance";
import { acquirePlayerWriteLease, releasePlayerWriteLease, PLAYER_WRITE_MUTEX } from "../src/server/player/PlayerWriteCoordination";
import { fixture, competition } from "./player-cleanup-e7-fixture";

let db:Firestore,app:App;
beforeAll(async()=>{
 if(process.env.GCLOUD_PROJECT!==DEMO_PROJECT || process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:8188" ||
    process.env.FIREBASE_AUTH_EMULATOR_HOST!=="127.0.0.1:9198" || process.env.NODE_ENV!=="test" ||
    process.env.LUDI_CLEANUP_AUTONOMOUS_DEMO!=="1" || process.env.LUDI_CLEANUP_FINAL_DEMO!=="1" ||
    process.env.LUDI_PLAYER_MERGE_ENABLED!=="true" || process.env.LUDI_PLAYER_MERGE_V3_DEMO!=="true")throw Error("A3B2 DEMO ONLY");
 app=initializeApp({projectId:DEMO_PROJECT},"cleanup-a3b2");db=getFirestore(app,"default");
 expect(await db.listCollections()).toHaveLength(0);
 await db.doc(FINAL_EPOCH_PATH).create({kind:"cleanup-public-epoch-v1",epoch:1});
 await db.doc("admins/alice").create({active:true});
 await db.doc("admins/bob").create({active:true});
});
afterAll(async()=>{if(db)await db.terminate();if(app)await deleteApp(app);});
async function archived(tag:string){
 const x=fixture(tag),batch=db.batch(),id=randomUUID(),ids=[x.a,x.b];
 for(const r of x.rows)batch.create(db.doc(r.path),r.data);
 await batch.commit();
 const {plan}=await prepareArchiveJob(db,"alice",id,competition,ids);
 const input:JobBinding={action:"archive",competitionId:competition,playerIds:ids,planDigest:plan.digest};
 await confirmJob(db,"alice",id,input);
 expect((await runArchiveJob(db,"alice",id,input)).status).toBe("committed");
 return {x,ids,audit:db.doc("playerCleanupFinalAudits/"+plan.batchId),archivePlan:plan};
}
const epoch=async()=> (await db.doc(FINAL_EPOCH_PATH).get()).get("epoch");
test("restore binds exact archived batch, competition, contents and admin; atomic success and idempotent retry",async()=>{
 const {x,ids,audit,archivePlan}=await archived("a3b2");
 expect(await epoch()).toBe(2);
 await expect(prepareRestoreJob(db,"alice",randomUUID(),competition,[x.a])).rejects.toThrow("E7_RESTORE_CONFLICT");
 await expect(prepareRestoreJob(db,"alice",randomUUID(),"championship",ids)).rejects.toThrow("FINAL_RESTORE_COMPETITION_MISMATCH");
 const id=randomUUID();
 const {plan,job}=await prepareRestoreJob(db,"alice",id,competition,ids);
 expect(job.status).toBe("awaiting_confirmation");
 expect(plan.productionWriteAuthorized).toBe(false);
 expect(plan.batchId).toBe(archivePlan.batchId);
 expect(plan.digest).toMatch(/^[a-f0-9]{64}$/);
 expect(plan.digest).not.toBe(archivePlan.digest);
 expect(plan.changedDocuments).toBe(archivePlan.changedDocuments);
 const input:JobBinding={action:"restore",competitionId:competition,playerIds:ids,planDigest:plan.digest};
 expect((await prepareRestoreJob(db,"alice",id,competition,[...ids].reverse())).job).toEqual(job);
 await expect(runRestoreJob(db,"bob",id,input)).rejects.toThrow("JOB_FORBIDDEN");
 await expect(runRestoreJob(db,"alice",id,input)).rejects.toThrow("JOB_INVALID_STATE");
 await expect(restoreFinalForJob(db,id,randomUUID(),competition,ids,plan.digest)).rejects.toThrow();
 expect(await epoch()).toBe(2);
 expect((await db.doc(PLAYER_WRITE_MUTEX).get()).exists).toBe(false);
 await confirmJob(db,"alice",id,input);
 await expect(runRestoreJob(db,"alice",id,{...input,playerIds:[x.a]})).rejects.toThrow("JOB_BINDING_MISMATCH");
 await expect(runRestoreJob(db,"alice",id,{...input,planDigest:"b".repeat(64)})).rejects.toThrow("JOB_BINDING_MISMATCH");
 const lease=await acquirePlayerWriteLease(db,"lineup");
 try {await expect(runRestoreJob(db,"alice",id,input)).rejects.toThrow();}
 finally {await releasePlayerWriteLease(db,lease);}
 expect((await getJob(db,"alice",id)).status).toBe("queued");
 const result=await runRestoreJob(db,"alice",id,input);
 expect(result.status).toBe("committed");
 expect(result.commit).toEqual({batchId:plan.batchId,changedDocuments:plan.changedDocuments,epoch:3});
 for(const r of x.rows)expect((await db.doc(r.path).get()).data()).toEqual(r.data);
 for(const player of ids)expect((await db.doc("playerMergeTombstones/"+player).get()).exists).toBe(false);
 expect((await audit.get()).get("status")).toBe("restored");
 expect((await audit.collection("backups").get()).size).toBe(plan.changedDocuments);
 expect((await db.doc(PLAYER_WRITE_MUTEX).get()).exists).toBe(false);
 expect(await runRestoreJob(db,"alice",id,input)).toEqual(result);
 expect(await epoch()).toBe(3);
 await expect(prepareRestoreJob(db,"alice",randomUUID(),competition,ids)).rejects.toThrow("E7_RESTORE_CONFLICT");
});
test("tampered backup blocks preparation without changing data or locking competition",async()=>{
 const {x,ids,audit}=await archived("a3b2-tamper");
 const currentEpoch=await epoch();
 await audit.collection("backups").doc("0").update({tampered:true});
 await expect(prepareRestoreJob(db,"alice",randomUUID(),competition,ids)).rejects.toThrow("E7_RESTORE_CONFLICT");
 expect(await epoch()).toBe(currentEpoch);
 expect((await audit.get()).get("status")).toBe("completed");
 expect((await db.doc("players/"+x.a).get()).exists).toBe(false);
 expect((await db.doc(PLAYER_WRITE_MUTEX).get()).exists).toBe(false);
});
test("post-confirmation report edit prevents any restore and preserves mutex for review",async()=>{
 const {x,ids,audit}=await archived("a3b2-drift");
 const currentEpoch=await epoch(),id=randomUUID();
 const {plan}=await prepareRestoreJob(db,"alice",id,competition,ids);
 const input:JobBinding={action:"restore",competitionId:competition,playerIds:ids,planDigest:plan.digest};
 await confirmJob(db,"alice",id,input);
 await db.doc(x.reportPath).update({postArchiveEdit:true});
 await expect(runRestoreJob(db,"alice",id,input)).rejects.toThrow("E7_RESTORE_CONFLICT");
 const status=await getJob(db,"alice",id);
 expect(status.status).toBe("review_required");expect(status.commit).toBeUndefined();
 expect((await db.doc(x.reportPath).get()).get("postArchiveEdit")).toBe(true);
 for(const player of ids){
  expect((await db.doc("players/"+player).get()).exists).toBe(false);
  expect((await db.doc("playerMergeTombstones/"+player).get()).exists).toBe(true);
 }
 expect((await audit.get()).get("status")).toBe("completed");
 expect(await epoch()).toBe(currentEpoch);
 expect((await db.doc(PLAYER_WRITE_MUTEX).get()).get("jobId")).toBe(id);
 await expect(acquirePlayerWriteLease(db,"quiz")).rejects.toThrow();
 await expect(runRestoreJob(db,"alice",id,input)).rejects.toThrow("JOB_INVALID_STATE");
});
