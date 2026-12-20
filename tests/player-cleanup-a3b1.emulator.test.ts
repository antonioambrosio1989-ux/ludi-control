import { beforeAll, afterAll, test, expect } from "vitest";
import { initializeApp, deleteApp, type App } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { randomUUID } from "node:crypto";
import { DEMO_PROJECT } from "../src/services/player/playerMergeSafety";
import { prepareArchiveJob, runArchiveJob } from "../src/server/player/PlayerCleanupAutonomousArchive";
import { confirmJob, getJob, type JobBinding } from "../src/server/player/PlayerCleanupAutonomousJobs";
import { archiveFinalForJob, restoreFinal, FINAL_EPOCH_PATH } from "../src/server/player/PlayerCleanupMaintenance";
import { acquirePlayerWriteLease, releasePlayerWriteLease, PLAYER_WRITE_MUTEX } from "../src/server/player/PlayerWriteCoordination";
import { fixture, competition } from "./player-cleanup-e7-fixture";

let db:Firestore,app:App;
beforeAll(async()=>{
 if(process.env.GCLOUD_PROJECT!==DEMO_PROJECT || process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:8188" ||
    process.env.FIREBASE_AUTH_EMULATOR_HOST!=="127.0.0.1:9198" || process.env.NODE_ENV!=="test" ||
    process.env.LUDI_CLEANUP_AUTONOMOUS_DEMO!=="1" || process.env.LUDI_CLEANUP_FINAL_DEMO!=="1" ||
    process.env.LUDI_PLAYER_MERGE_ENABLED!=="true" || process.env.LUDI_PLAYER_MERGE_V3_DEMO!=="true")throw Error("A3B1 DEMO ONLY");
 app=initializeApp({projectId:DEMO_PROJECT},"cleanup-a3b1");db=getFirestore(app,"default");
 expect(await db.listCollections()).toHaveLength(0);
 await db.doc(FINAL_EPOCH_PATH).create({kind:"cleanup-public-epoch-v1",epoch:1});
 await db.doc("admins/alice").create({active:true});
 await db.doc("admins/bob").create({active:true});
});
afterAll(async()=>{if(db)await db.terminate();if(app)await deleteApp(app);});
async function seed(tag:string){
 const x=fixture(tag),batch=db.batch();
 for(const r of x.rows)batch.create(db.doc(r.path),r.data);
 await batch.commit();
 return x;
}
test("confirmed server plan archives atomically; repeating the request cannot increment epoch twice; legacy restore still works",async()=>{
 const x=await seed("a3b1"),id=randomUUID(),ids=[x.a,x.b];
 const {plan,job}=await prepareArchiveJob(db,"alice",id,competition,ids);
 const input:JobBinding={action:"archive",competitionId:competition,playerIds:ids,planDigest:plan.digest};
 expect(job.status).toBe("awaiting_confirmation");
 expect(plan.productionWriteAuthorized).toBe(false);
 expect(plan.appearances.map(a=>a.count)).toEqual([1,1]);
 await expect(runArchiveJob(db,"alice",id,input)).rejects.toThrow("JOB_INVALID_STATE");
 await expect(runArchiveJob(db,"bob",id,input)).rejects.toThrow("JOB_FORBIDDEN");
 await expect(archiveFinalForJob(db,id,randomUUID(),competition,ids,plan.digest)).rejects.toThrow();
 expect((await db.doc(PLAYER_WRITE_MUTEX).get()).exists).toBe(false);
 expect((await db.doc(FINAL_EPOCH_PATH).get()).get("epoch")).toBe(1);
 await confirmJob(db,"alice",id,input);
 const lease=await acquirePlayerWriteLease(db,"lineup");
 try {await expect(runArchiveJob(db,"alice",id,input)).rejects.toThrow();}
 finally {await releasePlayerWriteLease(db,lease);}
 expect((await getJob(db,"alice",id)).status).toBe("queued");
 await expect(runArchiveJob(db,"alice",id,{...input,planDigest:"b".repeat(64)})).rejects.toThrow("JOB_BINDING_MISMATCH");
 const result=await runArchiveJob(db,"alice",id,input);
 expect(result.status).toBe("committed");
 expect(result.commit).toEqual({batchId:plan.batchId,changedDocuments:plan.changedDocuments,epoch:2});
 expect(result).not.toHaveProperty("workerToken");
 const audit=db.doc("playerCleanupFinalAudits/"+plan.batchId);
 expect((await audit.get()).get("status")).toBe("completed");
 expect((await audit.collection("backups").get()).size).toBe(plan.changedDocuments);
 for(const player of ids){
  expect((await db.doc("players/"+player).get()).exists).toBe(false);
  expect((await db.doc("playerMergeTombstones/"+player).get()).get("batchId")).toBe(plan.batchId);
  expect(JSON.stringify((await db.doc(x.reportPath).get()).data())).not.toContain(player);
 }
 expect((await db.doc(PLAYER_WRITE_MUTEX).get()).exists).toBe(false);
 expect(await runArchiveJob(db,"alice",id,{...input,playerIds:[...ids].reverse()})).toEqual(result);
 expect((await db.doc(FINAL_EPOCH_PATH).get()).get("epoch")).toBe(2);
 await restoreFinal(db,{mode:"demo"},ids);
 for(const r of x.rows)expect((await db.doc(r.path).get()).data()).toEqual(r.data);
 expect((await audit.get()).get("status")).toBe("restored");
 expect((await db.doc(FINAL_EPOCH_PATH).get()).get("epoch")).toBe(3);
});
test("stale plan writes no player or audit changes; uncertainty preserves common mutex",async()=>{
 const x=await seed("a3b1-stale"),id=randomUUID(),ids=[x.a,x.b];
 const {plan}=await prepareArchiveJob(db,"alice",id,competition,ids);
 const input:JobBinding={action:"archive",competitionId:competition,playerIds:ids,planDigest:plan.digest};
 await confirmJob(db,"alice",id,input);
 await db.doc("players/"+x.a).update({firstName:"Changed after confirmation"});
 await expect(runArchiveJob(db,"alice",id,input)).rejects.toThrow("FINAL_PLAN_CHANGED");
 const status=await getJob(db,"alice",id);
 expect(status.status).toBe("review_required");expect(status.commit).toBeUndefined();
 expect((await db.doc("players/"+x.a).get()).get("firstName")).toBe("Changed after confirmation");
 expect((await db.doc("players/"+x.b).get()).exists).toBe(true);
 expect((await db.doc("playerCleanupFinalAudits/"+plan.batchId).get()).exists).toBe(false);
 expect((await db.doc("playerMergeTombstones/"+x.a).get()).exists).toBe(false);
 expect((await db.doc(FINAL_EPOCH_PATH).get()).get("epoch")).toBe(3);
 expect((await db.doc(PLAYER_WRITE_MUTEX).get()).get("jobId")).toBe(id);
 await expect(acquirePlayerWriteLease(db,"quiz")).rejects.toThrow();
 await expect(runArchiveJob(db,"alice",id,input)).rejects.toThrow("JOB_INVALID_STATE");
 // The dedicated emulator is destroyed, not unlocked manually.
});
