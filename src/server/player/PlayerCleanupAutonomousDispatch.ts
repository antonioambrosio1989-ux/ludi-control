import { assertPlayerWriteUnlocked, PLAYER_WRITE_MUTEX } from "./PlayerWriteCoordination";
import {productionRole,assertProductionEnabled} from "./PlayerCleanupProductionContext";
import { createHash, randomUUID } from "node:crypto";
import { FieldPath, type Firestore, type Transaction } from "firebase-admin/firestore";
import { parseCleanupPreviewSelection } from "../../services/player/PlayerCleanupPreviewModel";
import { assertAutonomousJobWorker, assertAutonomousJobContext, assertAutonomousJobIds, getStoredJob, AUTONOMOUS_JOBS } from "./PlayerCleanupAutonomousJobs";
import { prepareArchiveJob } from "./PlayerCleanupAutonomousArchive";
import { prepareRestoreJob } from "./PlayerCleanupAutonomousRestore";
import { runStoredJob } from "./PlayerCleanupAutonomousStored";

// Durable transport ledger, not the authoritative mutation ledger.
// Only jobId + phase are passed to a worker; never a token, UID or selection.
// A dispatched request is not retried automatically, even after a timeout.
export const AUTONOMOUS_REQUESTS="playerCleanupAutonomousRequests";
const TTL=20*60*1000;
const uuid=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const hash=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
const uid=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
type Phase="prepare"|"execute";
type Status="pending"|"running"|"succeeded"|"review_required";
type Payload={phase:"prepare";action:"archive"|"restore";competitionId:string;playerIds:string[]}|{phase:"execute";planDigest:string};
type Result={status:"awaiting_confirmation"|"committed";planDigest:string;changedDocuments:number;epoch?:number};
type Launch={state:"reserved";nonce:string}|{state:"bound";nonce:string;executionName:string};
const executionName=(db:Firestore,v:unknown):v is string=>typeof v==="string"&&
 (productionRole(db)?/^ludi-cleanup-autonomous-prod-[a-z0-9]{5,32}$/:/^ludi-cleanup-autonomous-a10-[a-z0-9]{5,32}$/).test(v);
type Row={kind:"cleanup-dispatch-v1";jobId:string;phase:Phase;adminUid:string;payload:Buffer;fingerprint:string;
  createdAtMs:number;expiresAtMs:number;status:Status;workerToken:string|null;result?:Result;launch?:Launch};
const requireThat=(ok:unknown,code:string)=>{if(!ok)throw Error(code);};
function normalize(db:Firestore,v:unknown):Payload{
  if(!v||typeof v!=="object"||Array.isArray(v))throw Error("DISPATCH_INVALID_PAYLOAD");
  const x=v as Record<string,unknown>,keys=Object.keys(x).sort().join(",");
  if(x.phase==="prepare"&&keys==="action,competitionId,phase,playerIds"&&(x.action==="archive"||x.action==="restore")){
    const s=parseCleanupPreviewSelection(x.competitionId,x.playerIds);
    assertAutonomousJobIds(db,s.playerIds);
    return {phase:"prepare",action:x.action,competitionId:s.competitionId,playerIds:s.playerIds};
  }
  if(x.phase==="execute"&&keys==="phase,planDigest"&&hash(x.planDigest))return {phase:"execute",planDigest:x.planDigest};
  throw Error("DISPATCH_INVALID_PAYLOAD");
}
function encode(p:Payload){return Buffer.from(JSON.stringify(p),"utf8");}
function digest(b:Buffer,id:string,phase:Phase,actor:string){
  return createHash("sha256").update(JSON.stringify([id,phase,actor,b.toString("base64")])).digest("hex");
}
function ref(db:Firestore,id:string,phase:Phase){
  requireThat(uuid(id)&&(phase==="prepare"||phase==="execute"),"DISPATCH_INVALID_ID");
  return db.collection(AUTONOMOUS_REQUESTS).doc(id+"-"+phase);
}
function decode(db:Firestore,raw:unknown,id:string,phase:Phase):{row:Row;payload:Payload}{
  if(!raw||typeof raw!=="object")throw Error("DISPATCH_NOT_FOUND");
  const r=raw as Row;
  if(r.kind!=="cleanup-dispatch-v1"||r.jobId!==id||r.phase!==phase||!uid(r.adminUid)||
     !["pending","running","succeeded","review_required"].includes(r.status)||
     !Number.isSafeInteger(r.createdAtMs)||r.createdAtMs<1||!Number.isSafeInteger(r.expiresAtMs)||r.expiresAtMs-r.createdAtMs!==TTL||
     !Buffer.isBuffer(r.payload)||r.payload.length<1||r.payload.length>2048||digest(r.payload,id,phase,r.adminUid)!==r.fingerprint||
     (r.status==="running"?!uuid(r.workerToken):r.workerToken!==null))throw Error("DISPATCH_CORRUPT");
  if(r.launch!==undefined){
    const l=r.launch;
    if(!l||!uuid(l.nonce)||!["reserved","bound"].includes(l.state)||
      (l.state==="reserved"?Object.keys(l).sort().join(",")!=="nonce,state"||
        r.status!=="pending":Object.keys(l).sort().join(",")!=="executionName,nonce,state"||
        !executionName(db,l.executionName)))throw Error("DISPATCH_LAUNCH_CORRUPT");
  }
  let p:Payload;
  try{p=normalize(db,JSON.parse(r.payload.toString("utf8")));}catch{throw Error("DISPATCH_CORRUPT");}
  if(p.phase!==phase||!encode(p).equals(r.payload))throw Error("DISPATCH_CORRUPT");
  if(r.status==="succeeded"){
    const v=r.result;
    if(!v||v.status!==(phase==="prepare"?"awaiting_confirmation":"committed")||!hash(v.planDigest)||
       !Number.isSafeInteger(v.changedDocuments)||v.changedDocuments<1||v.changedDocuments>45||
       (phase==="prepare"?v.epoch!==undefined:!Number.isSafeInteger(v.epoch)||Number(v.epoch)<2)||
       (p.phase==="execute"&&v.planDigest!==p.planDigest))throw Error("DISPATCH_CORRUPT");
  }else if(r.result!==undefined)throw Error("DISPATCH_CORRUPT");
  return {row:r,payload:p};
}
function view(db:Firestore,r:Row){
  const result=r.result?{status:r.result.status,planDigest:r.result.planDigest,changedDocuments:r.result.changedDocuments,
    ...(r.result.epoch!==undefined?{epoch:r.result.epoch}:{})}:undefined;
  return {jobId:r.jobId,phase:r.phase,status:r.status,createdAtMs:r.createdAtMs,expiresAtMs:r.expiresAtMs,
    ...(result?{result}:{}),...(r.launch?{launchState:r.launch.state}:{}),productionWriteAuthorized:!!productionRole(db)};
}
async function active(db:Firestore,tx:Transaction,actor:string){
  await assertProductionEnabled(db,tx);
  if(!uid(actor)||(await tx.get(db.doc("admins/"+actor))).get("active")!==true)throw Error("JOB_FORBIDDEN");
}

// Authenticated dispatcher only: actor comes from requireAdminApi (future
// route), not a client-supplied UID. Duplicate dispatch returns same row.
export async function enqueueCleanupRequest(db:Firestore,actor:string,id:string,input:Payload){
  if(productionRole(db))throw Error("AUTONOMOUS_FIXED_ONLY");
  return (await enqueue(db,actor,id,input)).request;
}
async function enqueue(db:Firestore,actor:string,id:string,input:Payload,nonce?:string){
  assertAutonomousJobContext(db);
  if(!uid(actor))throw Error("JOB_FORBIDDEN");
  const p=normalize(db,input),r=ref(db,id,p.phase),b=encode(p),fingerprint=digest(b,id,p.phase,actor);
  // A read-only authorization check also validates the existing job schema.
  const stored=p.phase==="execute"?await getStoredJob(db,actor,id):undefined;
  if(p.phase==="execute"&&stored?.binding.planDigest!==p.planDigest)throw Error("JOB_BINDING_MISMATCH");
  return db.runTransaction(async tx=>{
    await active(db,tx,actor); await assertPlayerWriteUnlocked(db,tx);
    const snap=await tx.get(r);
    if(snap.exists){
      const {row}=decode(db,snap.data(),id,p.phase);
      if(row.adminUid!==actor)throw Error("JOB_FORBIDDEN");
      if(row.fingerprint!==fingerprint)throw Error("DISPATCH_BINDING_MISMATCH");
      if((nonce!==undefined)!==(row.launch!==undefined))throw Error("DISPATCH_TRANSPORT_MISMATCH");
      return {request:view(db,row),admitted:false};
    }
    const job=await tx.get(db.collection(AUTONOMOUS_JOBS).doc(id));
    if(p.phase==="prepare"){
      if(job.exists)throw Error("DISPATCH_JOB_ALREADY_EXISTS");
    }else if(!job.exists||job.get("adminUid")!==actor||job.get("planDigest")!==p.planDigest||
       job.get("status")!=="queued"||typeof job.get("expiresAtMs")!=="number"||job.get("expiresAtMs")<=Date.now()){
      throw Error("JOB_INVALID_STATE");
    }
    const now=Date.now();
    const row:Row={kind:"cleanup-dispatch-v1",jobId:id,phase:p.phase,adminUid:actor,payload:b,fingerprint,
      createdAtMs:now,expiresAtMs:now+TTL,status:"pending",workerToken:null,
      ...(nonce?{launch:{state:"reserved" as const,nonce}}:{})};
    tx.create(r,row);return {request:view(db,row),admitted:nonce!==undefined};
  });
}
export async function getCleanupRequest(db:Firestore,actor:string,id:string,phase:Phase){
  assertAutonomousJobContext(db);
  const r=ref(db,id,phase);
  return db.runTransaction(async tx=>{
    await active(db,tx,actor);
    const {row}=decode(db,(await tx.get(r)).data(),id,phase);
    if(row.adminUid!==actor)throw Error("JOB_FORBIDDEN");
    return view(db,row);
  });
}
// A page reload must also recover preparation requests that have not yet
// produced an authoritative job. This is an owner-scoped administrative list.
export async function listCleanupRequests(db:Firestore,actor:string,afterId?:string){
  assertAutonomousJobContext(db);
  const parse=(key:string)=>{
    const phase=key.endsWith("-prepare")?"prepare":key.endsWith("-execute")?"execute":null;
    const id=phase?key.slice(0,-phase.length-1):"";
    if(!phase||!uuid(id))throw Error("DISPATCH_INVALID_ID");
    return {id,phase} as {id:string;phase:Phase};
  };
  if(afterId!==undefined)parse(afterId);
  return db.runTransaction(async tx=>{
    await active(db,tx,actor);
    let query=db.collection(AUTONOMOUS_REQUESTS).where("adminUid","==",actor).orderBy(FieldPath.documentId()).limit(26);
    if(afterId!==undefined)query=query.startAfter(afterId);
    const rows=(await tx.get(query)).docs;
    const requests=rows.slice(0,25).map(doc=>{
      const {id,phase}=parse(doc.id),{row}=decode(db,doc.data(),id,phase);
      if(row.adminUid!==actor)throw Error("JOB_FORBIDDEN");
      return view(db,row);
    });
    return {requests,nextCursor:rows.length>25?rows[24].id:null};
  });
}
// Read-only reconciliation. The reads are separate; a new poll may observe
// newer state. Never unlock, replay, or infer success from the transport row.
export async function getCleanupRequestStatus(db:Firestore,actor:string,id:string,phase:Phase){
  const request=await getCleanupRequest(db,actor,id,phase);
  try{
    return {request,authoritative:await getStoredJob(db,actor,id)};
  }catch(error){
    if(error instanceof Error&&error.message==="JOB_NOT_FOUND")return {request,authoritative:null};
    throw error;
  }
}
async function finish(db:Firestore,id:string,phase:Phase,token:string,result?:Result){
  assertAutonomousJobWorker(db);
  const r=ref(db,id,phase);
  return db.runTransaction(async tx=>{
    // A failed legacy worker may hold its own lock while it journals the failure.
    // Never let it write under an individual deletion or another job lock.
    const mutex=await tx.get(db.doc(PLAYER_WRITE_MUTEX));
    if(mutex.exists && (mutex.get("action")!=="cleanup-autonomous-job" || mutex.get("jobId")!==id)) throw Error("PLAYER_MERGE_BUSY");
    await assertProductionEnabled(db,tx);
    const {row}=decode(db,(await tx.get(r)).data(),id,phase);
    if(row.status!=="running"||row.workerToken!==token)throw Error("DISPATCH_LOCK_NOT_OWNED");
    const next:Row={...row,status:result?"succeeded":"review_required",workerToken:null,...(result?{result}:{})};
    // Validate the terminal schema before persisting it.
    decode(db,next,id,phase);
    tx.update(r,{status:next.status,workerToken:null,...(result?{result}:{})});
    return view(db,next);
  });
}

// Trusted worker entrypoint: it derives owner and immutable command solely
// from the persisted request. No public API or live worker is enabled here.
export async function processCleanupRequest(db:Firestore,id:string,phase:Phase){
  if(productionRole(db))throw Error("AUTONOMOUS_FIXED_ONLY");
  return processRequest(db,id,phase);
}
async function processRequest(db:Firestore,id:string,phase:Phase,execution?:string){
  assertAutonomousJobWorker(db);
  const r=ref(db,id,phase),token=randomUUID();
  const claim=await db.runTransaction(async tx=>{
    const {row,payload}=decode(db,(await tx.get(r)).data(),id,phase);
    await active(db,tx,row.adminUid); await assertPlayerWriteUnlocked(db,tx);
    if(execution===undefined ? row.launch!==undefined :
        row.launch?.state!=="bound"||row.launch.executionName!==execution)
      throw Error("DISPATCH_EXECUTION_MISMATCH");
    if(row.status==="succeeded")return {row,payload,already:true};
    if(row.status!=="pending")throw Error("DISPATCH_REVIEW_REQUIRED");
    if(row.expiresAtMs<=Date.now())throw Error("DISPATCH_EXPIRED");
    tx.update(r,{status:"running",workerToken:token});
    return {row,payload,already:false};
  });
  if(claim.already)return view(db,claim.row);
  try{
    const p=claim.payload,actor=claim.row.adminUid;
    let result:Result;
    if(p.phase==="prepare"){
      const prepared=p.action==="archive"?await prepareArchiveJob(db,actor,id,p.competitionId,p.playerIds)
        :await prepareRestoreJob(db,actor,id,p.competitionId,p.playerIds);
      if(prepared.job.status!=="awaiting_confirmation"||prepared.plan.digest!==prepared.job.planDigest)throw Error("DISPATCH_JOB_STATE_CHANGED");
      result={status:"awaiting_confirmation",planDigest:prepared.job.planDigest,changedDocuments:prepared.plan.changedDocuments};
    }else{
      const stored=await getStoredJob(db,actor,id);
      if(stored.binding.planDigest!==p.planDigest)throw Error("JOB_BINDING_MISMATCH");
      const job=await runStoredJob(db,actor,id);
      if(job.status!=="committed"||!job.commit)throw Error("DISPATCH_JOB_STATE_CHANGED");
      result={status:"committed",planDigest:job.planDigest,changedDocuments:job.commit.changedDocuments,epoch:job.commit.epoch};
    }
    return await finish(db,id,phase,token,result);
  }catch(error){
    // If the completion response was lost, do not overwrite success. If the
    // worker crashed, running remains as a durable fence. The job and audit,
    // not this transport row, determine whether any archive actually occurred.
    try{await finish(db,id,phase,token);}catch{/* inspect authoritative job; never replay */}
    throw error;
  }
}

// A10: reserve exactly one launch attempt before the external call. A lost
// response or failed binding leaves a durable reserved row; never auto-retry.
// No real Cloud call is installed or enabled by this emulator-only patch.
export async function dispatchFixedCleanupRequest(db:Firestore,actor:string,id:string,input:Payload,
    launch:()=>Promise<string>){
  assertAutonomousJobContext(db);
  const p=normalize(db,input),r=ref(db,id,p.phase),nonce=randomUUID();
  const admitted=await enqueue(db,actor,id,input,nonce);
  if(!admitted.admitted)return admitted.request;
  // No retries (including on timeout or a missing execution name).
  const execution=await launch();
  if(!executionName(db,execution))throw Error("DISPATCH_INVALID_EXECUTION");
  return db.runTransaction(async tx=>{
    await active(db,tx,actor); await assertPlayerWriteUnlocked(db,tx);
    const {row}=decode(db,(await tx.get(r)).data(),id,p.phase);
    if(row.adminUid!==actor||row.status!=="pending"||row.expiresAtMs<=Date.now()||
       row.launch?.state!=="reserved"||row.launch.nonce!==nonce)
      throw Error("DISPATCH_LAUNCH_STATE_CHANGED");
    const existing=await tx.get(db.collection(AUTONOMOUS_REQUESTS)
      .where("launch.executionName","==",execution).limit(2));
    if(!existing.empty)throw Error("DISPATCH_EXECUTION_ALREADY_BOUND");
    const bound:Launch={state:"bound",nonce,executionName:execution};
    const next={...row,launch:bound};
    decode(db,next,id,p.phase);
    tx.update(r,{launch:bound});
    return view(db,next);
  });
}

// The fixed Cloud entrypoint will supply only its own platform execution name.
// Wait briefly for the authenticated dispatcher to bind the Run API response;
// an unbound, duplicated or old execution cannot consume another request.
export async function processFixedCleanupExecution(db:Firestore,execution:string,waitMs=45000){
  assertAutonomousJobWorker(db);
  if(!executionName(db,execution)||!Number.isSafeInteger(waitMs)||waitMs<0||waitMs>45000)
    throw Error("DISPATCH_INVALID_EXECUTION");
  const deadline=Date.now()+waitMs;
  do{
    const rows=await db.collection(AUTONOMOUS_REQUESTS)
      .where("launch.executionName","==",execution).limit(2).get();
    if(rows.size>1)throw Error("DISPATCH_EXECUTION_ALREADY_BOUND");
    if(rows.size===1){
      const doc=rows.docs[0],phase=doc.id.endsWith("-prepare")?"prepare":
        doc.id.endsWith("-execute")?"execute":null;
      if(!phase)throw Error("DISPATCH_INVALID_ID");
      const id=doc.id.slice(0,-phase.length-1);
      return processRequest(db,id,phase,execution);
    }
    const remaining=deadline-Date.now();
    if(remaining<=0)break;
    await new Promise(resolve=>setTimeout(resolve,Math.min(500,remaining)));
  }while(Date.now()<deadline);
  throw Error("DISPATCH_EXECUTION_UNBOUND");
}
