import type { Firestore } from "firebase-admin/firestore";
import { prepareArchiveFinalForJob, archiveFinalForJob } from "./PlayerCleanupMaintenance";
import { parseCleanupPreviewSelection } from "../../services/player/PlayerCleanupPreviewModel";
import { assertJobPreparationAllowed, createJob, getBoundJob, claimBoundJob, beginMutation, markReviewRequired, type JobBinding } from "./PlayerCleanupAutonomousJobs";

// A3B1: trusted emulator harness, NOT an HTTP handler. Plan digest is computed
// by the server, not accepted from the browser when the job is created.
export async function prepareArchiveJob(db:Firestore,actor:string,id:string,competitionId:string,playerIds:string[]){
  const selection=parseCleanupPreviewSelection(competitionId,playerIds);
  await assertJobPreparationAllowed(db,actor,id);
  const plan=await prepareArchiveFinalForJob(db,selection.competitionId,selection.playerIds);
  const input:JobBinding={action:"archive",competitionId:plan.competitionId,playerIds:plan.playerIds,planDigest:plan.digest};
  const job=await createJob(db,actor,id,input);
  return {job,plan};
}
export async function runArchiveJob(db:Firestore,actor:string,id:string,input:JobBinding){
  input={...input,...parseCleanupPreviewSelection(input.competitionId,input.playerIds)};
  if(input.action!=="archive")throw Error("JOB_INVALID_BINDING");
  const initial=await getBoundJob(db,actor,id,input);
  if(initial.status==="committed")return initial; // lost response / repeat request
  const {token}=await claimBoundJob(db,actor,id,input);
  // Do not catch a failed claim and release a lock the worker may not own.
  // Once this marker is requested, unknown outcomes keep the mutex.
  await beginMutation(db,id,token);
  try{
    await archiveFinalForJob(db,id,token,input.competitionId,input.playerIds,input.planDigest);
  }catch(error){
    // If a commit response was lost, its durable state is authoritative.
    // Otherwise fail closed. No retry, unlock or success fabricated here.
    const current=await getBoundJob(db,actor,id,input);
    if(current.status==="committed")return current;
    if(current.status==="mutation_started")await markReviewRequired(db,id,token);
    throw error;
  }
  return getBoundJob(db,actor,id,input);
}
