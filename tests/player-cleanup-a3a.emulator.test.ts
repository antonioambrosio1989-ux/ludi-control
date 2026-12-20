import { afterAll, beforeAll, expect, test } from "vitest";
import { initializeApp, deleteApp, type App } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { randomUUID } from "node:crypto";
import { AUTONOMOUS_JOBS, createJob, getJob, confirmJob, cancelJob, claimJob, abortBeforeMutation, beginMutation, markReviewRequired, type JobBinding } from "../src/server/player/PlayerCleanupAutonomousJobs";
import { acquirePlayerWriteLease, releasePlayerWriteLease, PLAYER_WRITE_MUTEX } from "../src/server/player/PlayerWriteCoordination";
import { acquireFinalLock } from "../src/server/player/PlayerCleanupMaintenanceGate";
const project="demo-ludi-player-merge-v3";
const input:JobBinding={action:"archive",competitionId:"league-one",playerIds:["player-b","player-a"],planDigest:"a".repeat(64)};
let app:App; let db:Firestore;
beforeAll(async()=>{
  if(process.env.GCLOUD_PROJECT!==project || process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:8188" ||
     process.env.FIREBASE_AUTH_EMULATOR_HOST!=="127.0.0.1:9198" || process.env.NODE_ENV!=="test" ||
     process.env.LUDI_CLEANUP_AUTONOMOUS_DEMO!=="1" || process.env.LUDI_CLEANUP_FINAL_DEMO!=="1" ||
     process.env.LUDI_PLAYER_MERGE_ENABLED!=="true" || process.env.LUDI_PLAYER_MERGE_V3_DEMO!=="true") throw Error("A3A DEMO ONLY");
  app=initializeApp({projectId:project},"cleanup-a3a"); db=getFirestore(app,"default");
  expect(await db.listCollections()).toHaveLength(0);
  for(const [actor,active] of [["alice",true],["bob",true],["inactive",false]] as const) await db.doc("admins/"+actor).create({active});
});
afterAll(async()=>{if(db) await db.terminate(); if(app) await deleteApp(app);});
async function queued(actor="alice",b=input){const id=randomUUID();await createJob(db,actor,id,b);await confirmJob(db,actor,id,b);return id;}
test("demo gate, active admin, canonical selection, idempotency, confirmation and cancellation",async()=>{
  const id=randomUUID();
  delete process.env.LUDI_CLEANUP_AUTONOMOUS_DEMO;
  try {await expect(createJob(db,"alice",id,input)).rejects.toThrow("AUTONOMOUS_DEMO_ONLY");}
  finally {process.env.LUDI_CLEANUP_AUTONOMOUS_DEMO="1";}
  expect((await db.collection(AUTONOMOUS_JOBS).get()).empty).toBe(true);
  await expect(createJob(db,"inactive",id,input)).rejects.toThrow("JOB_FORBIDDEN");
  await expect(createJob(db,"alice","bad",input)).rejects.toThrow("JOB_INVALID_ID");
  await expect(createJob(db,"alice",id,{...input,planDigest:"invalid"})).rejects.toThrow();
  await expect(createJob(db,"alice",id,{...input,playerIds:["player-a","player-a"]})).rejects.toThrow();
  const first=await createJob(db,"alice",id,input);
  expect(first.status).toBe("awaiting_confirmation");
  expect(await createJob(db,"alice",id,{...input,playerIds:[...input.playerIds].reverse()})).toEqual(first);
  await expect(createJob(db,"bob",id,input)).rejects.toThrow("JOB_FORBIDDEN");
  await expect(getJob(db,"bob",id)).rejects.toThrow("JOB_FORBIDDEN");
  await expect(confirmJob(db,"bob",id,input)).rejects.toThrow("JOB_FORBIDDEN");
  for(const changed of [{...input,planDigest:"b".repeat(64)},{...input,playerIds:["other"]},{...input,action:"restore" as const}])
    await expect(confirmJob(db,"alice",id,changed)).rejects.toThrow("JOB_BINDING_MISMATCH");
  await expect(claimJob(db,id)).rejects.toThrow("JOB_INVALID_STATE");
  const q=await confirmJob(db,"alice",id,input);
  expect(q.status).toBe("queued");
  expect(await confirmJob(db,"alice",id,input)).toEqual(q);
  expect((await db.doc(PLAYER_WRITE_MUTEX).get()).exists).toBe(false);
  expect((await cancelJob(db,"alice",id)).status).toBe("cancelled");
  await expect(claimJob(db,id)).rejects.toThrow();
  expect(await createJob(db,"alice",id,input)).toEqual(await getJob(db,"alice",id));
});
test("expired and revoked jobs cannot claim; malformed records fail closed",async()=>{
  const id=await queued(); const r=db.collection(AUTONOMOUS_JOBS).doc(id);
  const now=Date.now(); await r.update({createdAtMs:now-660000,expiresAtMs:now-60000});
  await expect(claimJob(db,id)).rejects.toThrow("JOB_EXPIRED");
  const id2=await queued("bob");
  await db.doc("admins/bob").update({active:false});
  try {await expect(claimJob(db,id2)).rejects.toThrow("JOB_FORBIDDEN");}
  finally {await db.doc("admins/bob").update({active:true});}
  await r.update({schemaVersion:999}); await expect(getJob(db,"alice",id)).rejects.toThrow("JOB_CORRUPT");
  expect((await db.doc(PLAYER_WRITE_MUTEX).get()).exists).toBe(false);
});
test("leases and parallel jobs exclude each other; only the correct token may abort before mutation",async()=>{
  const a=await queued(),b=await queued();
  const lease=await acquirePlayerWriteLease(db,"lineup");
  try {await expect(claimJob(db,a)).rejects.toThrow();expect((await getJob(db,"alice",a)).status).toBe("queued");}
  finally {await releasePlayerWriteLease(db,lease);}
  const results=await Promise.allSettled([claimJob(db,a),claimJob(db,b)]);
  const wins=results.filter(r=>r.status==="fulfilled");
  expect(wins).toHaveLength(1);
  const win=wins[0]; if(win.status!=="fulfilled") throw Error("missing winner");
  const {job,token}=win.value;
  const loser=job.jobId===a?b:a;
  expect((await db.doc(PLAYER_WRITE_MUTEX).get()).get("token")).toBe(token);
  expect(await getJob(db,"alice",job.jobId)).not.toHaveProperty("workerToken");
  await expect(cancelJob(db,"alice",job.jobId)).rejects.toThrow("JOB_INVALID_STATE");
  await expect(abortBeforeMutation(db,job.jobId,randomUUID())).rejects.toThrow("JOB_LOCK_NOT_OWNED");
  await expect(acquirePlayerWriteLease(db,"quiz")).rejects.toThrow();
  expect((await abortBeforeMutation(db,job.jobId,token)).status).toBe("aborted_before_mutation");
  expect((await db.doc(PLAYER_WRITE_MUTEX).get()).exists).toBe(false);
  const next=await claimJob(db,loser); await abortBeforeMutation(db,loser,next.token);
});
test("mutation boundary never releases uncertain lock; restore uses same lifecycle",async()=>{
  const id=await queued("alice",{...input,action:"restore"});
  const {token}=await claimJob(db,id);
  await db.doc("admins/alice").update({active:false});
  try {await expect(beginMutation(db,id,token)).rejects.toThrow("JOB_FORBIDDEN");}
  finally {await db.doc("admins/alice").update({active:true});}
  await expect(beginMutation(db,id,randomUUID())).rejects.toThrow("JOB_LOCK_NOT_OWNED");
  expect((await beginMutation(db,id,token)).status).toBe("mutation_started");
  await expect(abortBeforeMutation(db,id,token)).rejects.toThrow("JOB_INVALID_STATE");
  await expect(markReviewRequired(db,id,randomUUID())).rejects.toThrow("JOB_LOCK_NOT_OWNED");
  expect((await markReviewRequired(db,id,token)).status).toBe("review_required");
  expect((await getJob(db,"alice",id)).status).toBe("review_required");
  expect((await db.doc(PLAYER_WRITE_MUTEX).get()).get("token")).toBe(token);
  await expect(acquireFinalLock(db,{mode:"demo"},"archive",input.planDigest)).rejects.toThrow();
  await expect(acquirePlayerWriteLease(db,"media")).rejects.toThrow();
  await expect(abortBeforeMutation(db,id,token)).rejects.toThrow();
  // No unlock here. This fresh emulator is destroyed after the test suite.
});
