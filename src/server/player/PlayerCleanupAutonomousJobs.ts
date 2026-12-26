import { productionRole, assertProductionEnabled } from "./PlayerCleanupProductionContext";
import { createHash, randomUUID } from "node:crypto";
import { FieldPath, FieldValue, type Firestore, type Transaction } from "firebase-admin/firestore";
import { parseCleanupPreviewSelection } from "../../services/player/PlayerCleanupPreviewModel";
import { assertFinalContext } from "./PlayerCleanupMaintenanceGate";
import { assertExclusivePlayerWriteAvailable, assertPlayerWriteUnlocked, PLAYER_WRITE_MUTEX } from "./PlayerWriteCoordination";

// A3D: emulator-only state machine. No HTTP entrypoint.
// The caller must supply an authenticated UID, never one taken from a request body.
export const AUTONOMOUS_JOBS = "playerCleanupAutonomousJobs";
const LOCK_ACTION = "cleanup-autonomous-job";
const TTL = 10 * 60 * 1000;
const uuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const hash = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
const uid = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(v);
const action = (v: unknown): v is Action => v === "archive" || v === "restore";
type Action = "archive" | "restore";
type Status = "awaiting_confirmation" | "queued" | "claimed" | "mutation_started" | "review_required" | "cancelled" | "aborted_before_mutation" | "committed" | "recovered_without_commit";
const statuses: readonly Status[] = ["awaiting_confirmation","queued","claimed","mutation_started","review_required","cancelled","aborted_before_mutation","committed","recovered_without_commit"];
export type JobBinding = { action: Action; competitionId: string; playerIds: string[]; planDigest: string };
export type JobCommit = { batchId: string; changedDocuments: number; epoch: number };
export type JobView = { jobId: string; adminUid: string; action: Action; selectionFingerprint: string; planDigest: string; status: Status; createdAtMs: number; expiresAtMs: number; commit?: JobCommit };
type Job = JobView & { schemaVersion: 1 | 2; selectionPayload?: Buffer; workerToken: string | null; recoveryWitness?: string };
export function assertAutonomousJobWorker(db: Firestore): "demo" | "production" {
  const role=productionRole(db);
  if(role==="worker")return "production";
  if(role==="web")throw Error("AUTONOMOUS_WORKER_ONLY");
  assertFinalContext(db, {mode:"demo"});
  if (process.env.NODE_ENV !== "test" || process.env.LUDI_CLEANUP_AUTONOMOUS_DEMO !== "1" ||
      process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:8188" ||
      process.env.FIREBASE_AUTH_EMULATOR_HOST !== "127.0.0.1:9198")
    throw Error("AUTONOMOUS_DEMO_ONLY");
  // Production-shaped documents are exercised ONLY inside the same local demo
  // emulator. This is a data-shape selector, never a production grant.
  if(process.env.VERCEL || process.env.LUDI_CLEANUP_FINAL_MODE)throw Error("AUTONOMOUS_DEMO_ONLY");
  const rehearsal=process.env.LUDI_CLEANUP_AUTONOMOUS_REHEARSAL;
  if(rehearsal!==undefined && rehearsal!=="1")throw Error("AUTONOMOUS_INVALID_REHEARSAL");
  return rehearsal==="1"?"production":"demo";
}
export function assertAutonomousJobContext(db:Firestore):"demo"|"production"{
  return productionRole(db)? "production":assertAutonomousJobWorker(db);
}
export function assertAutonomousJobDemo(db:Firestore) {
  if(assertAutonomousJobWorker(db)!=="demo")throw Error("AUTONOMOUS_DEMO_ONLY");
}
export function assertAutonomousJobIds(db:Firestore, ids:readonly string[]) {
  const mode=assertAutonomousJobContext(db);
  if(productionRole(db)){
    if(ids.some(id=>id.startsWith("cleanup-e4-fixture-")||id.startsWith("cleanup-rehearsal-")))throw Error("FINAL_SYNTHETIC_ONLY");
    return mode;
  }
  const pattern=mode==="demo"?/^cleanup-e4-fixture-[a-z0-9-]{1,60}$/:/^cleanup-rehearsal-[a-z0-9-]{1,60}$/;
  if(!ids.every(id=>pattern.test(id)))throw Error("FINAL_SYNTHETIC_ONLY");
  return mode;
}
function checkedId(jobId: string) { if (!uuid(jobId)) throw Error("JOB_INVALID_ID"); }
function binding(b: JobBinding) {
  if (!b || !action(b.action) || !hash(b.planDigest)) throw Error("JOB_INVALID_BINDING");
  const selection = parseCleanupPreviewSelection(b.competitionId,b.playerIds);
  return {action:b.action,planDigest:b.planDigest,
    selectionFingerprint:createHash("sha256").update(JSON.stringify(selection)).digest("hex")};
}
function view(j: Job): JobView {
  const {jobId,adminUid,action,selectionFingerprint,planDigest,status,createdAtMs,expiresAtMs} = j;
  return {jobId,adminUid,action,selectionFingerprint,planDigest,status,createdAtMs,expiresAtMs,...(j.commit ? {commit:{batchId:j.commit.batchId,changedDocuments:j.commit.changedDocuments,epoch:j.commit.epoch}} : {})};
}
async function active(db: Firestore, tx: Transaction, actor: string) {
  await assertProductionEnabled(db,tx);
  if (!uid(actor) || (await tx.get(db.doc("admins/"+actor))).get("active") !== true) throw Error("JOB_FORBIDDEN");
}
export async function assertJobPreparationAllowed(db:Firestore,actor:string,id:string){
  assertAutonomousJobWorker(db); checkedId(id);
  await db.runTransaction(tx=>active(db,tx,actor));
}
function owner(j: Job, actor: string) { if (j.adminUid !== actor) throw Error("JOB_FORBIDDEN"); }
function same(j: Job, b: ReturnType<typeof binding>) {
  if (j.action !== b.action || j.planDigest !== b.planDigest || j.selectionFingerprint !== b.selectionFingerprint)
    throw Error("JOB_BINDING_MISMATCH");
}
function validCommit(value: unknown): value is JobCommit {
  if (!value || typeof value !== "object") return false;
  const c=value as JobCommit;
  return typeof c.batchId==="string" && /^batch-[a-f0-9]{64}$/.test(c.batchId) &&
    Number.isSafeInteger(c.changedDocuments) && c.changedDocuments>=1 && c.changedDocuments<=45 &&
    Number.isSafeInteger(c.epoch) && c.epoch>=2;
}
// Administrative selection metadata, not a live roster reference. Firestore Bytes
// preserve the canonical encoding. This is not encryption or a credential.
function storedSelection(j: Job) {
  if(j.schemaVersion===1)throw Error("JOB_PAYLOAD_MISSING");
  const raw=j.selectionPayload;
  if(!Buffer.isBuffer(raw)||raw.length<1||raw.length>2048)throw Error("JOB_CORRUPT");
  try{
    const value=JSON.parse(raw.toString("utf8"));
    const selection=parseCleanupPreviewSelection(value.competitionId,value.playerIds);
    const canonical=Buffer.from(JSON.stringify(selection),"utf8");
    if(!raw.equals(canonical)||createHash("sha256").update(canonical).digest("hex")!==j.selectionFingerprint)
      throw Error("JOB_CORRUPT");
    return selection;
  }catch{throw Error("JOB_CORRUPT");}
}
function decode(data: unknown, jobId: string): Job {
  if (!data || typeof data !== "object") throw Error("JOB_NOT_FOUND");
  const j = data as Job;
  const locked = ["claimed","mutation_started","review_required"].includes(j.status);
  if ((j.schemaVersion !== 1 && j.schemaVersion !== 2) || j.jobId !== jobId || !uid(j.adminUid) || !action(j.action) ||
      !hash(j.selectionFingerprint) || !hash(j.planDigest) || !statuses.includes(j.status) ||
      !Number.isSafeInteger(j.createdAtMs) || !Number.isSafeInteger(j.expiresAtMs) ||
      j.createdAtMs <= 0 || j.expiresAtMs - j.createdAtMs !== TTL ||
      (locked ? !uuid(j.workerToken) : j.workerToken !== null) ||
      (j.status==="committed" ? !validCommit(j.commit) : j.commit!==undefined) ||
      (j.recoveryWitness!==undefined && !hash(j.recoveryWitness)) ||
      (j.status==="recovered_without_commit" && !hash(j.recoveryWitness)))
    throw Error("JOB_CORRUPT");
  if(j.schemaVersion===2)storedSelection(j);
  else if(j.selectionPayload!==undefined)throw Error("JOB_CORRUPT");
  return j;
}
function ref(db: Firestore, id: string) { checkedId(id); return db.collection(AUTONOMOUS_JOBS).doc(id); }
async function read(db: Firestore, tx: Transaction, id: string) { return decode((await tx.get(ref(db,id))).data(),id); }
function fresh(j: Job) { if (j.expiresAtMs <= Date.now()) throw Error("JOB_EXPIRED"); }
function state(j: Job, expected: Status) { if (j.status !== expected) throw Error("JOB_INVALID_STATE"); }

export async function createJob(db: Firestore, actor: string, id: string, input: JobBinding): Promise<JobView> {
  assertAutonomousJobWorker(db); const r = ref(db,id);
  const selection=parseCleanupPreviewSelection(input.competitionId,input.playerIds);
  const b=binding({...input,...selection});
  if(assertAutonomousJobWorker(db)==="production")assertAutonomousJobIds(db,selection.playerIds);
  const selectionPayload=Buffer.from(JSON.stringify(selection),"utf8");
  return db.runTransaction(async tx => {
    await active(db,tx,actor); await assertPlayerWriteUnlocked(db,tx);
    const snap = await tx.get(r);
    if (snap.exists) { const j = decode(snap.data(),id); owner(j,actor); same(j,b); return view(j); }
    const now = Date.now();
    const j: Job = {schemaVersion:2,selectionPayload,jobId:id,adminUid:actor,...b,status:"awaiting_confirmation",createdAtMs:now,expiresAtMs:now+TTL,workerToken:null};
    tx.create(r,j); return view(j);
  });
}
export async function getJob(db: Firestore, actor: string, id: string): Promise<JobView> {
  assertAutonomousJobContext(db);
  return db.runTransaction(async tx => { await active(db,tx,actor); const j=await read(db,tx,id); owner(j,actor); return view(j); });
}
// Only active owners can reload the exact immutable selection.
export async function getStoredJob(db:Firestore,actor:string,id:string):Promise<{job:JobView;binding:JobBinding}>{
  assertAutonomousJobContext(db);
  return db.runTransaction(async tx=>{
    await active(db,tx,actor);
    const j=await read(db,tx,id);owner(j,actor);
    return {job:view(j),binding:{action:j.action,planDigest:j.planDigest,...storedSelection(j)}};
  });
}
const PAGE_SIZE=25;
export async function listStoredJobs(db:Firestore,actor:string,afterId?:string):Promise<{jobs:JobView[];nextCursor:string|null}>{
  assertAutonomousJobContext(db);
  if(afterId!==undefined)checkedId(afterId);
  return db.runTransaction(async tx=>{
    await active(db,tx,actor);
    let query=db.collection(AUTONOMOUS_JOBS).where("adminUid","==",actor).orderBy(FieldPath.documentId()).limit(PAGE_SIZE+1);
    if(afterId!==undefined)query=query.startAfter(afterId);
    const rows=(await tx.get(query)).docs;
    const jobs=rows.slice(0,PAGE_SIZE).map(row=>{
      checkedId(row.id);
      const j=decode(row.data(),row.id);owner(j,actor);return view(j);
    });
    return {jobs,nextCursor:rows.length>PAGE_SIZE?jobs[jobs.length-1].jobId:null};
  });
}
export async function confirmJob(db: Firestore, actor: string, id: string, input: JobBinding): Promise<JobView> {
  assertAutonomousJobContext(db); const b=binding(input);
  return db.runTransaction(async tx => {
    await active(db,tx,actor); await assertPlayerWriteUnlocked(db,tx); const j=await read(db,tx,id); owner(j,actor); same(j,b); fresh(j);
    if (j.status === "queued") return view(j);
    state(j,"awaiting_confirmation");
    tx.update(ref(db,id),{status:"queued"}); return view({...j,status:"queued"});
  });
}
export async function cancelJob(db: Firestore, actor: string, id: string): Promise<JobView> {
  assertAutonomousJobContext(db);
  return db.runTransaction(async tx => {
    await active(db,tx,actor); await assertPlayerWriteUnlocked(db,tx); const j=await read(db,tx,id); owner(j,actor);
    if (j.status === "cancelled") return view(j);
    if (j.status !== "awaiting_confirmation" && j.status !== "queued") throw Error("JOB_INVALID_STATE");
    tx.update(ref(db,id),{status:"cancelled"}); return view({...j,status:"cancelled"});
  });
}
// Internal worker only. Claim and common mutex acquisition are indivisible.
// Do not retry with a new token after an uncertain commit; inspect the job first.
export async function claimJob(db: Firestore, id: string): Promise<{job:JobView; token:string}> {
  assertAutonomousJobDemo(db);
  return claimBound(db,id);
}
export async function getBoundJob(db:Firestore,actor:string,id:string,input:JobBinding):Promise<JobView>{
  assertAutonomousJobContext(db); const b=binding(input);
  return db.runTransaction(async tx=>{ await active(db,tx,actor); const j=await read(db,tx,id); owner(j,actor); same(j,b); return view(j); });
}
export async function claimBoundJob(db:Firestore,actor:string,id:string,input:JobBinding){
  return claimBound(db,id,{actor,input});
}
// A bound claim records a private witness of the audit, tombstones and epoch
// before taking the mutex. The selection payload is separate administrative metadata.
// The fence is NOT a backup or proof of arbitrary external writes.
async function recoveryWitness(db:Firestore,tx:Transaction,input:JobBinding):Promise<string>{
  const {competitionId,playerIds}=parseCleanupPreviewSelection(input.competitionId,input.playerIds);
  const synthetic=assertAutonomousJobIds(db,playerIds)==="demo";
  const batchId="batch-"+createHash("sha256").update(JSON.stringify(playerIds)).digest("hex");
  const [epoch,audit,...tombs]=await Promise.all([
    tx.get(db.doc("playerCleanupPublicEpoch/global")),
    tx.get(db.doc("playerCleanupFinalAudits/"+batchId)),
    ...playerIds.map(id=>tx.get(db.doc("playerMergeTombstones/"+id)))
  ]);
  const value:unknown=epoch.get("epoch");
  if(!epoch.exists||epoch.get("kind")!=="cleanup-public-epoch-v1"||
      typeof value!=="number"||!Number.isSafeInteger(value)||value<1||value>=Number.MAX_SAFE_INTEGER)
    throw Error("JOB_RECOVERY_EPOCH_INVALID");
  if(input.action==="archive"){
    if(audit.exists||tombs.some(t=>t.exists))throw Error("JOB_RECOVERY_ARCHIVE_CONFLICT");
  }else{
    if(!audit.exists||audit.get("kind")!=="cleanup-final-v1"||audit.get("status")!=="completed"||
      audit.get("batchId")!==batchId||audit.get("competitionId")!==competitionId||
      JSON.stringify(audit.get("playerIds"))!==JSON.stringify(playerIds)||
      audit.get("syntheticCleanupFixture")!==synthetic||!audit.createTime||!audit.updateTime?.isEqual(audit.createTime)||
      !tombs.every((t,i)=>t.exists&&t.get("kind")==="cleanup-final-v1"&&t.get("batchId")===batchId&&
         t.get("playerId")===playerIds[i]&&t.get("auditPath")===audit.ref.path&&
         t.get("syntheticCleanupFixture")===synthetic&&t.createTime?.isEqual(audit.createTime!)&&t.updateTime?.isEqual(audit.createTime!)))
      throw Error("JOB_RECOVERY_RESTORE_CONFLICT");
  }
  const stamps=[epoch,audit,...tombs].map(s=>s.exists
    ? [s.ref.path,s.updateTime!.seconds,s.updateTime!.nanoseconds]
    : [s.ref.path,null]);
  return createHash("sha256").update(JSON.stringify({version:"atomic-fence-v1",batchId,action:input.action,epoch:value,stamps})).digest("hex");
}
async function claimBound(db: Firestore, id: string, expected?:{actor:string;input:JobBinding}): Promise<{job:JobView; token:string}> {
  assertAutonomousJobWorker(db); checkedId(id); const token=randomUUID();
  return db.runTransaction(async tx => {
    const j=await read(db,tx,id); state(j,"queued"); fresh(j); await active(db,tx,j.adminUid);
    if(expected){owner(j,expected.actor);same(j,binding(expected.input));}
    await assertExclusivePlayerWriteAvailable(db,tx);
    const witness=expected?await recoveryWitness(db,tx,expected.input):undefined;
    fresh(j);
    tx.create(db.doc(PLAYER_WRITE_MUTEX),{token,action:LOCK_ACTION,jobId:id,acquiredAt:FieldValue.serverTimestamp()});
    tx.update(ref(db,id),{status:"claimed",workerToken:token,...(witness?{recoveryWitness:witness}:{})});
    return {job:view({...j,status:"claimed"}),token};
  });
}
async function owned(db: Firestore, tx: Transaction, id: string, token: string, expected: Status) {
  const j=await read(db,tx,id); state(j,expected);
  const lock=await tx.get(db.doc(PLAYER_WRITE_MUTEX));
  if (!uuid(token) || j.workerToken !== token || !lock.exists || lock.get("token") !== token ||
      lock.get("jobId") !== id || lock.get("action") !== LOCK_ACTION) throw Error("JOB_LOCK_NOT_OWNED");
  return j;
}
export async function abortBeforeMutation(db: Firestore, id: string, token: string): Promise<JobView> {
  assertAutonomousJobWorker(db);
  return db.runTransaction(async tx => {
    const j=await owned(db,tx,id,token,"claimed");
    tx.update(ref(db,id),{status:"aborted_before_mutation",workerToken:null}); tx.delete(db.doc(PLAYER_WRITE_MUTEX));
    return view({...j,status:"aborted_before_mutation"});
  });
}
// A crash after this point must
// preserve the mutex. Future reconciliation must prove the actual audit outcome.
export async function beginMutation(db: Firestore, id: string, token: string): Promise<JobView> {
  assertAutonomousJobWorker(db);
  return db.runTransaction(async tx => {
    const j=await owned(db,tx,id,token,"claimed"); await active(db,tx,j.adminUid); fresh(j);
    tx.update(ref(db,id),{status:"mutation_started"}); return view({...j,status:"mutation_started"});
  });
}
export async function markReviewRequired(db: Firestore, id: string, token: string): Promise<JobView> {
  assertAutonomousJobWorker(db);
  return db.runTransaction(async tx => {
    const j=await owned(db,tx,id,token,"mutation_started");
    tx.update(ref(db,id),{status:"review_required"}); return view({...j,status:"review_required"});
  });
}

// The maintenance engine calls this in the SAME transaction as all data writes,
// backups, audit and epoch. No separately committed success marker is allowed.
// All authorization reads MUST precede the engine's first write.
export async function authorizeArchiveJobCommit(db:Firestore,tx:Transaction,id:string,token:string,input:JobBinding){
  return authorizeJobCommit(db,tx,id,token,input,"archive");
}
export async function authorizeRestoreJobCommit(db:Firestore,tx:Transaction,id:string,token:string,input:JobBinding){
  return authorizeJobCommit(db,tx,id,token,input,"restore");
}
async function authorizeJobCommit(db:Firestore,tx:Transaction,id:string,token:string,input:JobBinding,expected:Action){
  assertAutonomousJobWorker(db);
  if(input.action!==expected)throw Error("JOB_INVALID_BINDING");
  const j=await owned(db,tx,id,token,"mutation_started");
  same(j,binding(input)); await active(db,tx,j.adminUid);
  if(!j.recoveryWitness || j.recoveryWitness!==await recoveryWitness(db,tx,input))throw Error("JOB_RECOVERY_WITNESS_CHANGED");
  return (commit:JobCommit)=>{
    if(!validCommit(commit))throw Error("JOB_INVALID_COMMIT");
    tx.update(ref(db,id),{status:"committed",workerToken:null,commit});
    tx.delete(db.doc(PLAYER_WRITE_MUTEX));
  };
}

// Explicit owner-authorized recovery; no time-based unlock and no replay.
// The job and mutex are transaction read dependencies of EVERY actual commit.
// If the old worker committed first, this returns its durable success. If
// recovery wins, the terminal state fences out even a worker still running.
// A mismatch never deletes the lock. Only this protocol's bound jobs qualify.
export async function recoverInterruptedJob(db:Firestore,actor:string,id:string,input:JobBinding):Promise<JobView>{
  assertAutonomousJobContext(db);
  const selection=parseCleanupPreviewSelection(input.competitionId,input.playerIds);
  input={...input,...selection};
  const b=binding(input);
  return db.runTransaction(async tx=>{
    await active(db,tx,actor);
    const j=await read(db,tx,id); owner(j,actor); same(j,b);
    if(j.status==="committed"||j.status==="recovered_without_commit")return view(j);
    if(j.status!=="claimed"&&j.status!=="mutation_started"&&j.status!=="review_required")throw Error("JOB_INVALID_STATE");
    if(!j.recoveryWitness||!j.workerToken)throw Error("JOB_RECOVERY_WITNESS_MISSING");
    await owned(db,tx,id,j.workerToken,j.status);
    if(j.recoveryWitness!==await recoveryWitness(db,tx,input))throw Error("JOB_RECOVERY_WITNESS_CHANGED");
    tx.update(ref(db,id),{status:"recovered_without_commit",workerToken:null});
    tx.delete(db.doc(PLAYER_WRITE_MUTEX));
    return view({...j,status:"recovered_without_commit"});
  });
}
