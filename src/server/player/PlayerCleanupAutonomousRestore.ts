import type { Firestore } from "firebase-admin/firestore";
import { prepareRestoreFinalForJob, restoreFinalForJob } from "./PlayerCleanupMaintenance";
import { parseCleanupPreviewSelection } from "../../services/player/PlayerCleanupPreviewModel";
import { assertJobPreparationAllowed, createJob, getBoundJob, claimBoundJob, beginMutation, markReviewRequired, type JobBinding } from "./PlayerCleanupAutonomousJobs";

// A3B2: trusted emulator harness, NOT an HTTP handler. Restore confirmation
// covers the complete archived batch and a server-calculated digest.
export async function prepareRestoreJob(db:Firestore,actor:string,id:string,competitionId:string,playerIds:string[]){
  const selection=parseCleanupPreviewSelection(competitionId,playerIds);
  await assertJobPreparationAllowed(db,actor,id);
  const plan=await prepareRestoreFinalForJob(db,selection.competitionId,selection.playerIds);
  const input:JobBinding={action:"restore",competitionId:plan.competitionId,playerIds:plan.playerIds,planDigest:plan.digest};
  const job=await createJob(db,actor,id,input);
  return {job,plan};
}
export async function runRestoreJob(db:Firestore,actor:string,id:string,input:JobBinding){
  input={...input,...parseCleanupPreviewSelection(input.competitionId,input.playerIds)};
  if(input.action!=="restore")throw Error("JOB_INVALID_BINDING");
  const initial=await getBoundJob(db,actor,id,input);
  if(initial.status==="committed")return initial;
  const {token}=await claimBoundJob(db,actor,id,input);
  await beginMutation(db,id,token);
  try{
    await restoreFinalForJob(db,id,token,input.competitionId,input.playerIds,input.planDigest);
  }catch(error){
    const current=await getBoundJob(db,actor,id,input);
    if(current.status==="committed")return current;
    if(current.status==="mutation_started")await markReviewRequired(db,id,token);
    throw error;
  }
  return getBoundJob(db,actor,id,input);
}
