import { beforeAll, afterAll, test, expect } from "vitest";
import { initializeApp, deleteApp, type App } from "firebase-admin/app";
import { FieldValue, getFirestore, type Firestore } from "firebase-admin/firestore";
import { randomUUID } from "node:crypto";
import { DEMO_PROJECT } from "../src/services/player/playerMergeSafety";
import { AUTONOMOUS_REQUESTS, enqueueCleanupRequest, getCleanupRequest, getCleanupRequestStatus, listCleanupRequests, processCleanupRequest } from "../src/server/player/PlayerCleanupAutonomousDispatch";
import { AUTONOMOUS_JOBS, cancelJob, getStoredJob } from "../src/server/player/PlayerCleanupAutonomousJobs";
import { FINAL_EPOCH_PATH } from "../src/server/player/PlayerCleanupMaintenance";
import { PLAYER_WRITE_MUTEX } from "../src/server/player/PlayerWriteCoordination";
import { confirmStoredJob } from "../src/server/player/PlayerCleanupAutonomousStored";
import { fixture, competition } from "./player-cleanup-e7-fixture";

let db:Firestore,app:App;
beforeAll(async()=>{
 if(process.env.LUDI_CLEANUP_AUTONOMOUS_REHEARSAL!=="1" ||
    process.env.GCLOUD_PROJECT!==DEMO_PROJECT || process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:8188" ||
    process.env.FIREBASE_AUTH_EMULATOR_HOST!=="127.0.0.1:9198" || process.env.NODE_ENV!=="test")
    throw Error("A7C LOCAL REHEARSAL ONLY");
 app=initializeApp({projectId:DEMO_PROJECT},"cleanup-a7c");db=getFirestore(app,"default");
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
const req=(id:string,phase:"prepare"|"execute")=>db.collection(AUTONOMOUS_REQUESTS).doc(id+"-"+phase);
async function prepared(x:Awaited<ReturnType<typeof seed>>,id:string,action:"archive"|"restore"="archive"){
 await enqueueCleanupRequest(db,"alice",id,{phase:"prepare",action,competitionId:competition,playerIds:[x.a,x.b]});
 const result=await processCleanupRequest(db,id,"prepare");
 expect(result.status).toBe("succeeded");
 if(!result.result)throw Error("missing result");
 return result.result;
}

test("enqueue, owner-scoped polling, explicit confirmation, durable worker archive and restore",async()=>{
 const x=await seed("a7c-main"),id=randomUUID(),e=await epoch();
 const payload={phase:"prepare",action:"archive",competitionId:competition,playerIds:[x.b,x.a]} as const;
 const input={...payload,playerIds:[...payload.playerIds]};
 const queued=await enqueueCleanupRequest(db,"alice",id,input);
 expect(queued.status).toBe("pending");expect(queued.productionWriteAuthorized).toBe(false);
 expect(await enqueueCleanupRequest(db,"alice",id,{...input,playerIds:[x.a,x.b]})).toEqual(queued);
 expect(await getCleanupRequest(db,"alice",id,"prepare")).toEqual(queued);
 expect((await listCleanupRequests(db,"alice")).requests).toEqual([queued]);
 expect((await listCleanupRequests(db,"bob")).requests).toEqual([]);
 expect((await getCleanupRequestStatus(db,"alice",id,"prepare")).authoritative).toBeNull();
 await expect(getCleanupRequest(db,"bob",id,"prepare")).rejects.toThrow("JOB_FORBIDDEN");
 await expect(enqueueCleanupRequest(db,"bob",id,input)).rejects.toThrow("JOB_FORBIDDEN");
 await expect(enqueueCleanupRequest(db,"alice",id,{...input,playerIds:[x.a]})).rejects.toThrow("DISPATCH_BINDING_MISMATCH");
 expect((await db.collection(AUTONOMOUS_JOBS).doc(id).get()).exists).toBe(false);
 expect(await epoch()).toBe(e);expect(await locked()).toBe(false);
 const runs=await Promise.allSettled([processCleanupRequest(db,id,"prepare"),processCleanupRequest(db,id,"prepare")]);
 expect(runs.some(r=>r.status==="fulfilled")).toBe(true);
 const ready=await getCleanupRequest(db,"alice",id,"prepare");
 expect(ready.status).toBe("succeeded");expect(await processCleanupRequest(db,id,"prepare")).toEqual(ready);
 expect(ready).not.toHaveProperty("payload");expect(ready).not.toHaveProperty("workerToken");
 const {job}=await getStoredJob(db,"alice",id);
 expect(job.status).toBe("awaiting_confirmation");
 expect(ready.result?.planDigest).toBe(job.planDigest);
 await expect(enqueueCleanupRequest(db,"alice",id,{phase:"execute",planDigest:job.planDigest})).rejects.toThrow("JOB_INVALID_STATE");
 await expect(enqueueCleanupRequest(db,"alice",id,{phase:"execute",planDigest:"b".repeat(64)})).rejects.toThrow("JOB_BINDING_MISMATCH");
 await confirmStoredJob(db,"alice",id,job.planDigest);
 const execute={phase:"execute" as const,planDigest:job.planDigest};
 await enqueueCleanupRequest(db,"alice",id,execute);
 expect(await locked()).toBe(false);expect(await epoch()).toBe(e);
 const archived=await processCleanupRequest(db,id,"execute");
 expect(archived.result?.status).toBe("committed");expect(await processCleanupRequest(db,id,"execute")).toEqual(archived);
 expect(await enqueueCleanupRequest(db,"alice",id,execute)).toEqual(archived);
 expect(await epoch()).toBe(e+1);expect(await locked()).toBe(false);
 // Simulate lost transport success marker after the atomic job commit.
 await req(id,"execute").update({status:"running",workerToken:randomUUID(),result:FieldValue.delete()});
 const reconciliation=await getCleanupRequestStatus(db,"alice",id,"execute");
 expect(reconciliation.request.status).toBe("running");
 expect(reconciliation.authoritative?.job.status).toBe("committed");
 await expect(processCleanupRequest(db,id,"execute")).rejects.toThrow("DISPATCH_REVIEW_REQUIRED");
 expect(await epoch()).toBe(e+1);
 for(const p of [x.a,x.b])expect((await db.doc("players/"+p).get()).exists).toBe(false);
 const rid=randomUUID(),restore=await prepared(x,rid,"restore");
 await confirmStoredJob(db,"alice",rid,restore.planDigest);
 await enqueueCleanupRequest(db,"alice",rid,{phase:"execute",planDigest:restore.planDigest});
 expect((await processCleanupRequest(db,rid,"execute")).result?.status).toBe("committed");
 expect(await epoch()).toBe(e+2);expect(await locked()).toBe(false);
 for(const row of x.rows)expect((await db.doc(row.path).get()).data()).toEqual(row.data);
});

test("cancelled job or interrupted dispatch cannot execute or be replayed",async()=>{
 const x=await seed("a7c-cancel"),id=randomUUID(),e=await epoch();
 const plan=await prepared(x,id);
 await confirmStoredJob(db,"alice",id,plan.planDigest);
 await enqueueCleanupRequest(db,"alice",id,{phase:"execute",planDigest:plan.planDigest});
 await cancelJob(db,"alice",id);
 await expect(processCleanupRequest(db,id,"execute")).rejects.toThrow("JOB_INVALID_STATE");
 expect((await getCleanupRequest(db,"alice",id,"execute")).status).toBe("review_required");
 await expect(processCleanupRequest(db,id,"execute")).rejects.toThrow("DISPATCH_REVIEW_REQUIRED");
 const id2=randomUUID();
 await enqueueCleanupRequest(db,"alice",id2,{phase:"prepare",action:"archive",competitionId:competition,playerIds:[x.a]});
 // Synthetic crash after successful dispatch claim and before engine invocation.
 await req(id2,"prepare").update({status:"running",workerToken:randomUUID()});
 await expect(processCleanupRequest(db,id2,"prepare")).rejects.toThrow("DISPATCH_REVIEW_REQUIRED");
 expect((await db.collection(AUTONOMOUS_JOBS).doc(id2).get()).exists).toBe(false);
 expect(await epoch()).toBe(e);expect(await locked()).toBe(false);
 for(const row of x.rows)expect((await db.doc(row.path).get()).data()).toEqual(row.data);
});

test("revoked admin and tampered payload cannot claim a pending command",async()=>{
 const id=randomUUID(),x=await seed("a7c-revoke"),e=await epoch();
 await enqueueCleanupRequest(db,"alice",id,{phase:"prepare",action:"archive",competitionId:competition,playerIds:[x.a]});
 await db.doc("admins/alice").update({active:false});
 try{await expect(processCleanupRequest(db,id,"prepare")).rejects.toThrow("JOB_FORBIDDEN");}
 finally{await db.doc("admins/alice").update({active:true});}
 await req(id,"prepare").update({payload:Buffer.from("{}")});
 await expect(processCleanupRequest(db,id,"prepare")).rejects.toThrow("DISPATCH_CORRUPT");
 expect((await db.collection(AUTONOMOUS_JOBS).doc(id).get()).exists).toBe(false);
 expect(await epoch()).toBe(e);expect(await locked()).toBe(false);
});

test("real rules deny browser access to the dispatch ledger even for active admin",async()=>{
 const res=await fetch("http://127.0.0.1:9198/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-key",{
  method:"POST",headers:{"Content-Type":"application/json"},
  body:JSON.stringify({email:"a7c-admin@example.invalid",password:"A7C-Synthetic-123!",returnSecureToken:true})
 });
 if(!res.ok)throw Error("AUTH_EMULATOR_SIGNUP_FAILED");
 const actor=await res.json() as {localId:string;idToken:string};
 await db.doc("admins/"+actor.localId).create({active:true});
 const id=randomUUID(),x=await seed("a7c-rules");
 await enqueueCleanupRequest(db,actor.localId,id,{phase:"prepare",action:"archive",competitionId:competition,playerIds:[x.a]});
 const path="http://127.0.0.1:8188/v1/projects/"+DEMO_PROJECT+"/databases/default/documents/"+AUTONOMOUS_REQUESTS+"/"+id+"-prepare";
 for(const method of ["GET","PATCH","DELETE"]){
  const r=await fetch(path,{method,headers:{Authorization:"Bearer "+actor.idToken,"Content-Type":"application/json"},
    ...(method==="PATCH"?{body:JSON.stringify({fields:{status:{stringValue:"succeeded"}}})}:{})});
  await r.text();expect(r.status).toBe(403);
 }
 expect((await getCleanupRequest(db,actor.localId,id,"prepare")).status).toBe("pending");
});
