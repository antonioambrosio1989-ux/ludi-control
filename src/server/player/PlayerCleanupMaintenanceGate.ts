import { PLAYER_WRITE_MUTEX, assertExclusivePlayerWriteAvailable } from "./PlayerWriteCoordination";
import { randomUUID } from "node:crypto";
import { FieldValue, type Firestore, type Transaction } from "firebase-admin/firestore";
import { canApplyMergeInDemo, DEMO_PROJECT } from "../../services/player/playerMergeSafety";

// Production writes are local maintenance-only, no API or client imports.
export type FinalApproval={kind:"ludi-cleanup-maintenance-approval-v1";projectId:"ludi-os";action:"archive"|"restore"|"bootstrap";
 digest:string;expiresAt:string;writerIsolationEvidence:string;backupEvidence:string;publicVerificationEvidence:string};
export type FinalContext={mode:"demo"|"production";approval?:FinalApproval};
type Action="archive"|"restore"|"bootstrap";
export const PLAYER_MERGE_LOCK_PATH = PLAYER_WRITE_MUTEX;
export function assertFinalContext(db:Firestore,ctx:FinalContext){
 const project=Reflect.get(db,"projectId");
 if(Reflect.get(db,"databaseId")!=="default")throw Error("FINAL_WRONG_DATABASE");
 if(ctx.mode==="demo"){
  if(project!==DEMO_PROJECT||process.env.GCLOUD_PROJECT!==DEMO_PROJECT||!canApplyMergeInDemo(process.env,DEMO_PROJECT)||
    process.env.LUDI_CLEANUP_FINAL_DEMO!=="1"||!/^127\.0\.0\.1:\d+$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST??""))throw Error("FINAL_DEMO_ONLY");
 }else if(project!=="ludi-os"||process.env.LUDI_CLEANUP_FINAL_MODE!=="maintenance"||
  process.env.FIRESTORE_EMULATOR_HOST||process.env.FIREBASE_AUTH_EMULATOR_HOST||process.env.VERCEL||
  process.env.NODE_ENV==="test")throw Error("FINAL_MAINTENANCE_ONLY");
}
export function assertApproval(db:Firestore,ctx:FinalContext,action:Action,digest:string){
 assertFinalContext(db,ctx);
 if(ctx.mode==="demo")return;
 const a=ctx.approval,deadline=Date.parse(a?.expiresAt??"");
 if(!a||a.kind!=="ludi-cleanup-maintenance-approval-v1"||a.projectId!=="ludi-os"||a.action!==action||a.digest!==digest||
  !Number.isFinite(deadline)||deadline<=Date.now()||deadline>Date.now()+30*60*1000||
  ![a.writerIsolationEvidence,a.backupEvidence,a.publicVerificationEvidence].every(v=>typeof v==="string"&&v.trim().length>=20&&v.length<=1000))
   throw Error("FINAL_APPROVAL_REQUIRED");
}
export async function acquireFinalLock(db:Firestore,ctx:FinalContext,action:Action,digest:string):Promise<string>{
  assertApproval(db,ctx,action,digest);
  const token = randomUUID();
  const ref = db.doc(PLAYER_MERGE_LOCK_PATH);
  await db.runTransaction(async tx => {
    await assertExclusivePlayerWriteAvailable(db, tx);
    tx.create(ref, {token, action, acquiredAt: FieldValue.serverTimestamp()});
  });
  return token;
}
export async function requireFinalLock(db:Firestore,ctx:FinalContext,tx:Transaction,token:string,action:Action,digest:string){
  assertApproval(db,ctx,action,digest);
  const snap = await tx.get(db.doc(PLAYER_MERGE_LOCK_PATH));
  if (!token || !snap.exists || snap.get("token") !== token || snap.get("action") !== action)
    throw new Error("Blocco operativo non posseduto: operazione annullata.");
}
export async function releaseFinalLock(db:Firestore,ctx:FinalContext,token:string):Promise<void>{
  assertFinalContext(db,ctx);
  const ref = db.doc(PLAYER_MERGE_LOCK_PATH);
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.get("token") !== token) throw new Error("Blocco operativo non posseduto: rilascio negato.");
    tx.delete(ref);
  });
}
