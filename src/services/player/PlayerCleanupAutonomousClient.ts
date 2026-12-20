import { parseCleanupPreviewSelection } from "./PlayerCleanupPreviewModel";

export type CleanupAction="archive"|"restore";
export type CleanupJobStatus="awaiting_confirmation"|"queued"|"claimed"|"mutation_started"|"review_required"|"cancelled"|"aborted_before_mutation"|"committed"|"recovered_without_commit";
export type CleanupJob={jobId:string;action:CleanupAction;planDigest:string;status:CleanupJobStatus;expiresAtMs:number;createdAtMs:number;commit?:{batchId:string;changedDocuments:number;epoch:number}};
export type CleanupBinding={competitionId:string;playerIds:string[];action:CleanupAction;planDigest:string};
export type CleanupDetail={job:CleanupJob;binding:CleanupBinding};
export type CleanupPrepared=CleanupDetail&{changedDocuments:number};
const statuses:CleanupJobStatus[]=["awaiting_confirmation","queued","claimed","mutation_started","review_required","cancelled","aborted_before_mutation","committed","recovered_without_commit"];
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
const id=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const hash=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f]{64}$/.test(v);
const action=(v:unknown):v is CleanupAction=>v==="archive"||v==="restore";
const integer=(v:unknown,min:number,max:number):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=min&&v<=max;
const invalid=()=>Error("Risposta DEMO non valida. Aggiorna il registro prima di proseguire.");
function envelope(v:unknown,production=false){
  if(!record(v)||v.demoOnly!==!production||v.productionWriteAuthorized!==production)throw invalid();
  return v;
}
function job(v:unknown):CleanupJob{
  if(!record(v)||!id(v.jobId)||!action(v.action)||!hash(v.planDigest)||!statuses.includes(v.status as CleanupJobStatus)||
    !integer(v.createdAtMs,1,Number.MAX_SAFE_INTEGER)||!integer(v.expiresAtMs,1,Number.MAX_SAFE_INTEGER)||v.expiresAtMs-v.createdAtMs!==600000)throw invalid();
  let commit:CleanupJob["commit"];
  if(v.status==="committed"){
    const c=v.commit;
    if(!record(c)||typeof c.batchId!=="string"||!/^batch-[a-f0-9]{64}$/.test(c.batchId)||!integer(c.changedDocuments,1,45)||!integer(c.epoch,2,Number.MAX_SAFE_INTEGER))throw invalid();
    commit={batchId:c.batchId,changedDocuments:c.changedDocuments,epoch:c.epoch};
  }else if(v.commit!==undefined)throw invalid();
  return {jobId:v.jobId,action:v.action,planDigest:v.planDigest,status:v.status as CleanupJobStatus,createdAtMs:v.createdAtMs,expiresAtMs:v.expiresAtMs,...(commit?{commit}:{})};
}
function binding(v:unknown,j:CleanupJob,production=false):CleanupBinding{
  if(!record(v)||v.action!==j.action||v.planDigest!==j.planDigest)throw invalid();
  const s=parseCleanupPreviewSelection(v.competitionId,v.playerIds);
  if(!production&&!s.playerIds.every(p=>/^cleanup-e4-fixture-[a-z0-9-]{1,60}$/.test(p)))throw invalid();
  return {...s,action:j.action,planDigest:j.planDigest};
}
export function parseCleanupJobDetail(v:unknown,expectedId:string,production=false):CleanupDetail{
  const e=envelope(v,production),j=job(e.job);
  if(j.jobId!==expectedId)throw invalid();
  return {job:j,binding:binding(e.binding,j,production)};
}
export function parseCleanupJobList(v:unknown){
  const e=envelope(v);
  if(!Array.isArray(e.jobs)||e.jobs.length>25||!(e.nextCursor===null||id(e.nextCursor)))throw invalid();
  const jobs=e.jobs.map(job);
  if(new Set(jobs.map(j=>j.jobId)).size!==jobs.length||
     (e.nextCursor!==null&&(jobs.length!==25||jobs[24].jobId!==e.nextCursor)))throw invalid();
  return {jobs,nextCursor:e.nextCursor as string|null};
}
export function parseCleanupPrepared(v:unknown,expected:{jobId:string;action:CleanupAction;competitionId:string;playerIds:string[]}):CleanupPrepared{
  const e=envelope(v),j=job(e.job),p=e.plan;
  if(j.jobId!==expected.jobId||j.action!==expected.action||j.status!=="awaiting_confirmation"||!record(p)||
     p.digest!==j.planDigest||p.productionWriteAuthorized!==false||p.diagnosticOnly!==true||!integer(p.changedDocuments,1,45))throw invalid();
  const b=binding({...p,action:j.action,planDigest:p.digest},j);
  const s=parseCleanupPreviewSelection(expected.competitionId,expected.playerIds);
  if(b.competitionId!==s.competitionId||JSON.stringify(b.playerIds)!==JSON.stringify(s.playerIds))throw invalid();
  return {job:j,binding:b,changedDocuments:p.changedDocuments};
}
export function parseCleanupJobMutation(v:unknown,previous:CleanupDetail,expectedStatuses:CleanupJobStatus[],production=false):CleanupDetail{
  const e=envelope(v,production),j=job(e.job);
  if(j.jobId!==previous.job.jobId||j.action!==previous.job.action||j.planDigest!==previous.job.planDigest||
    !expectedStatuses.includes(j.status))throw invalid();
  return {...previous,job:j};
}
