import type { Firestore } from "firebase-admin/firestore";
import { getStoredJob, confirmJob, recoverInterruptedJob } from "./PlayerCleanupAutonomousJobs";
import { runArchiveJob } from "./PlayerCleanupAutonomousArchive";
import { runRestoreJob } from "./PlayerCleanupAutonomousRestore";

// Trusted emulator-only adapters. All underlying authorization, digest,
// expiry, mutex and transaction fences still apply. No HTTP entrypoints.
export async function confirmStoredJob(db:Firestore,actor:string,id:string,expectedDigest:string){
  const {binding}=await getStoredJob(db,actor,id);
  if(binding.planDigest!==expectedDigest)throw Error("JOB_BINDING_MISMATCH");
  return confirmJob(db,actor,id,binding);
}
export async function runStoredJob(db:Firestore,actor:string,id:string){
  const {binding}=await getStoredJob(db,actor,id);
  return binding.action==="archive"?runArchiveJob(db,actor,id,binding):runRestoreJob(db,actor,id,binding);
}
export async function recoverStoredJob(db:Firestore,actor:string,id:string){
  const {binding}=await getStoredJob(db,actor,id);
  return recoverInterruptedJob(db,actor,id,binding);
}
