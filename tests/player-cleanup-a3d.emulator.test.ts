import { beforeAll, afterAll, test, expect } from "vitest";
import { initializeApp, deleteApp, type App } from "firebase-admin/app";
import { FieldValue, getFirestore, type Firestore } from "firebase-admin/firestore";
import { randomUUID } from "node:crypto";
import { DEMO_PROJECT } from "../src/services/player/playerMergeSafety";
import { prepareArchiveJob } from "../src/server/player/PlayerCleanupAutonomousArchive";
import { prepareRestoreJob } from "../src/server/player/PlayerCleanupAutonomousRestore";
import { AUTONOMOUS_JOBS, createJob, getJob, getStoredJob, listStoredJobs, claimBoundJob, beginMutation, type JobBinding } from "../src/server/player/PlayerCleanupAutonomousJobs";
import { archiveFinalForJob, FINAL_EPOCH_PATH } from "../src/server/player/PlayerCleanupMaintenance";
import { PLAYER_WRITE_MUTEX } from "../src/server/player/PlayerWriteCoordination";
import { confirmStoredJob, runStoredJob, recoverStoredJob } from "../src/server/player/PlayerCleanupAutonomousStored";
import { fixture, competition } from "./player-cleanup-e7-fixture";

let db:Firestore,app:App;
beforeAll(async()=>{
 if(process.env.GCLOUD_PROJECT!==DEMO_PROJECT || process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:8188" ||
    process.env.FIREBASE_AUTH_EMULATOR_HOST!=="127.0.0.1:9198" || process.env.NODE_ENV!=="test" ||
    process.env.LUDI_CLEANUP_AUTONOMOUS_DEMO!=="1" || process.env.LUDI_CLEANUP_FINAL_DEMO!=="1" ||
    process.env.LUDI_PLAYER_MERGE_ENABLED!=="true" || process.env.LUDI_PLAYER_MERGE_V3_DEMO!=="true")throw Error("A3D DEMO ONLY");
 app=initializeApp({projectId:DEMO_PROJECT},"cleanup-a3d");db=getFirestore(app,"default");
 expect(await db.listCollections()).toHaveLength(0);
 await db.doc(FINAL_EPOCH_PATH).create({kind:"cleanup-public-epoch-v1",epoch:1});
 await db.doc("admins/alice").create({active:true});
 await db.doc("admins/bob").create({active:true});
});
afterAll(async()=>{if(db)await db.terminate();if(app)await deleteApp(app);});
async function prepared(tag:string){
 const x=fixture(tag),batch=db.batch(),id=randomUUID(),ids=[x.a,x.b];
 for(const r of x.rows)batch.create(db.doc(r.path),r.data);
 await batch.commit();
 const {plan}=await prepareArchiveJob(db,"alice",id,competition,ids);
 return {x,id,ids,plan};
}
const epoch=async()=> (await db.doc(FINAL_EPOCH_PATH).get()).get("epoch");
const locked=async()=> (await db.doc(PLAYER_WRITE_MUTEX).get()).exists;
const jobRef=(id:string)=>db.collection(AUTONOMOUS_JOBS).doc(id);

test("persisted selection supports confirmation, archive, reload and complete restore without client selection",async()=>{
 const {x,id,ids,plan}=await prepared("a3d");
 const e=await epoch();
 const stored=await getStoredJob(db,"alice",id);
 expect(stored.binding).toEqual({action:"archive",competitionId:competition,playerIds:[...ids].sort(),planDigest:plan.digest});
 expect(stored.job.status).toBe("awaiting_confirmation");
 expect(stored.job).not.toHaveProperty("selectionPayload");
 expect(stored.job).not.toHaveProperty("workerToken");
 expect(stored.job).not.toHaveProperty("recoveryWitness");
 expect(Buffer.isBuffer((await jobRef(id).get()).get("selectionPayload"))).toBe(true);
 expect((await listStoredJobs(db,"alice")).jobs).toEqual([stored.job]);
 expect((await listStoredJobs(db,"bob")).jobs).toEqual([]);
 await expect(getStoredJob(db,"bob",id)).rejects.toThrow("JOB_FORBIDDEN");
 await expect(confirmStoredJob(db,"bob",id,plan.digest)).rejects.toThrow("JOB_FORBIDDEN");
 await expect(runStoredJob(db,"bob",id)).rejects.toThrow("JOB_FORBIDDEN");
 await expect(recoverStoredJob(db,"bob",id)).rejects.toThrow("JOB_FORBIDDEN");
 await expect(runStoredJob(db,"alice",id)).rejects.toThrow("JOB_INVALID_STATE");
 await expect(confirmStoredJob(db,"alice",id,"b".repeat(64))).rejects.toThrow("JOB_BINDING_MISMATCH");
 expect(await locked()).toBe(false);expect(await epoch()).toBe(e);
 await db.doc("admins/alice").update({active:false});
 await expect(listStoredJobs(db,"alice")).rejects.toThrow("JOB_FORBIDDEN");
 await expect(getStoredJob(db,"alice",id)).rejects.toThrow("JOB_FORBIDDEN");
 await db.doc("admins/alice").update({active:true});
 await confirmStoredJob(db,"alice",id,plan.digest);
 const archived=await runStoredJob(db,"alice",id);
 expect(archived.status).toBe("committed");
 expect(await runStoredJob(db,"alice",id)).toEqual(archived);
 expect(await epoch()).toBe(e+1);
 for(const player of ids)expect((await db.doc("players/"+player).get()).exists).toBe(false);
 const rid=randomUUID(),restore=await prepareRestoreJob(db,"alice",rid,competition,ids);
 expect((await getStoredJob(db,"alice",rid)).binding.action).toBe("restore");
 expect((await listStoredJobs(db,"alice")).jobs.map(j=>j.jobId).sort()).toEqual([id,rid].sort());
 await confirmStoredJob(db,"alice",rid,restore.plan.digest);
 const restored=await runStoredJob(db,"alice",rid);
 expect(restored.status).toBe("committed");
 expect(await runStoredJob(db,"alice",rid)).toEqual(restored);
 expect(await epoch()).toBe(e+2);expect(await locked()).toBe(false);
 for(const r of x.rows)expect((await db.doc(r.path).get()).data()).toEqual(r.data);
});
test("recovery can resume by job id, fences interrupted worker",async()=>{
 const {x,id,ids,plan}=await prepared("a3d-recover");
 const e=await epoch();
 await confirmStoredJob(db,"alice",id,plan.digest);
 const {binding}=await getStoredJob(db,"alice",id);
 const {token}=await claimBoundJob(db,"alice",id,binding);
 await beginMutation(db,id,token);
 const recovered=await recoverStoredJob(db,"alice",id);
 expect(recovered.status).toBe("recovered_without_commit");
 expect(await recoverStoredJob(db,"alice",id)).toEqual(recovered);
 await expect(runStoredJob(db,"alice",id)).rejects.toThrow("JOB_INVALID_STATE");
 await expect(archiveFinalForJob(db,id,token,competition,ids,plan.digest)).rejects.toThrow("JOB_INVALID_STATE");
 expect(await locked()).toBe(false);expect(await epoch()).toBe(e);
 for(const r of x.rows)expect((await db.doc(r.path).get()).data()).toEqual(r.data);
});
test("missing or tampered selection fails closed; old schema remains readable without manufactured selection",async()=>{
 const {x,id,plan}=await prepared("a3d-corrupt");
 const ref=jobRef(id),payload=(await ref.get()).get("selectionPayload");
 const e=await epoch();
 try{
  for(const selectionPayload of [Buffer.from('{"competitionId":"league-one","playerIds":["another"]}'),FieldValue.delete(),Buffer.alloc(2049)]){
   await ref.update({selectionPayload});
   await expect(getStoredJob(db,"alice",id)).rejects.toThrow("JOB_CORRUPT");
   await expect(confirmStoredJob(db,"alice",id,plan.digest)).rejects.toThrow("JOB_CORRUPT");
   await expect(runStoredJob(db,"alice",id)).rejects.toThrow("JOB_CORRUPT");
   expect(await locked()).toBe(false);expect(await epoch()).toBe(e);
  }
  await ref.update({schemaVersion:1,selectionPayload:FieldValue.delete()});
  expect((await getJob(db,"alice",id)).status).toBe("awaiting_confirmation");
  await expect(getStoredJob(db,"alice",id)).rejects.toThrow("JOB_PAYLOAD_MISSING");
 }finally{await ref.update({schemaVersion:2,selectionPayload:payload});}
 for(const r of x.rows)expect((await db.doc(r.path).get()).data()).toEqual(r.data);
});
test("owner-scoped pagination has no duplicate jobs and rejects malformed cursor",async()=>{
 const input:JobBinding={action:"archive",competitionId:competition,playerIds:["player-a"],planDigest:"a".repeat(64)};
 const ids=Array.from({length:27},()=>randomUUID());
 for(const id of ids)await createJob(db,"bob",id,input);
 await expect(listStoredJobs(db,"bob","invalid")).rejects.toThrow("JOB_INVALID_ID");
 const first=await listStoredJobs(db,"bob");
 expect(first.jobs).toHaveLength(25);
 expect(first.nextCursor).toBe(first.jobs[24].jobId);
 if(first.nextCursor===null)throw Error("missing page cursor");
 const second=await listStoredJobs(db,"bob",first.nextCursor);
 expect(second.jobs).toHaveLength(2);expect(second.nextCursor).toBeNull();
 expect([...first.jobs,...second.jobs].map(j=>j.jobId)).toEqual(ids.sort());
 for(const job of [...first.jobs,...second.jobs])expect(job.adminUid).toBe("bob");
});
