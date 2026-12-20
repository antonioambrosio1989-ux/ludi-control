import {parseCleanupJobDetail,type CleanupDetail} from "./PlayerCleanupAutonomousClient";
export type DispatchPhase="prepare"|"execute";
export type DispatchStatus="pending"|"running"|"succeeded"|"review_required";
type DispatchResult={status:"awaiting_confirmation"|"committed";planDigest:string;changedDocuments:number;epoch?:number};
export type DispatchRequest={jobId:string;phase:DispatchPhase;status:DispatchStatus;createdAtMs:number;expiresAtMs:number;launchState?:"reserved"|"bound";result?:DispatchResult};
export type CleanupDisplayName={playerId:string;name:string};
export type DispatchDetail={playerNames?:CleanupDisplayName[];request:DispatchRequest;authoritative:CleanupDetail|null;executionRequest:DispatchRequest|null};
const invalid=()=>Error("Risposta asincrona DEMO non valida. Aggiorna il registro.");
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
const id=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const hash=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
const int=(v:unknown,min:number,max:number):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=min&&v<=max;
const phases=["prepare","execute"] as const;
const states=["pending","running","succeeded","review_required"] as const;
function envelope(v:unknown,production=false){
 if(!record(v)||v.demoOnly!==!production||v.productionWriteAuthorized!==production)throw invalid();
 return v;
}
function row(v:unknown,production=false):DispatchRequest{
 if(!record(v)||v.productionWriteAuthorized!==production||!id(v.jobId)||!phases.includes(v.phase as DispatchPhase)||
  !states.includes(v.status as DispatchStatus)||!int(v.createdAtMs,1,Number.MAX_SAFE_INTEGER)||
  !int(v.expiresAtMs,1,Number.MAX_SAFE_INTEGER)||v.expiresAtMs-v.createdAtMs!==1200000)throw invalid();
 if(production&&(v.launchState!=="reserved"&&v.launchState!=="bound"||v.launchState==="reserved"&&v.status!=="pending"))throw invalid();
 let result:DispatchResult|undefined;
 if(v.status==="succeeded"){
  const r=v.result;
  if(!record(r)||r.status!==(v.phase==="prepare"?"awaiting_confirmation":"committed")||!hash(r.planDigest)||
    !int(r.changedDocuments,1,45)||(v.phase==="prepare"?r.epoch!==undefined:!int(r.epoch,2,Number.MAX_SAFE_INTEGER)))throw invalid();
  result={status:r.status as DispatchResult["status"],planDigest:r.planDigest,changedDocuments:r.changedDocuments,
   ...(typeof r.epoch==="number"?{epoch:r.epoch}:{})};
 }else if(v.result!==undefined)throw invalid();
 return {jobId:v.jobId,phase:v.phase as DispatchPhase,status:v.status as DispatchStatus,createdAtMs:v.createdAtMs,expiresAtMs:v.expiresAtMs,...(result?{result}:{}),...(production?{launchState:v.launchState as "reserved"|"bound"}:{})};
}
const key=(r:DispatchRequest)=>r.jobId+"-"+r.phase;
export function parseDispatchAccepted(v:unknown,jobId:string,phase:DispatchPhase,production=false){
 const r=row(envelope(v,production).request,production);
 if(r.jobId!==jobId||r.phase!==phase)throw invalid();return r;
}
export function parseDispatchList(v:unknown,production=false){
 const e=envelope(v,production);
 if(!Array.isArray(e.requests)||e.requests.length>25)throw invalid();
 const requests=e.requests.map(r=>row(r,production));
 if(new Set(requests.map(key)).size!==requests.length||
   !(e.nextCursor===null||(requests.length===25&&e.nextCursor===key(requests[24]))))throw invalid();
 return {requests,nextCursor:e.nextCursor as string|null};
}
export function parseDispatchDetail(v:unknown,jobId:string,phase:DispatchPhase,production=false):DispatchDetail{
 const e=envelope(v,production),r=parseDispatchAccepted(v,jobId,phase,production);
 const authoritative=e.authoritative===null?null:record(e.authoritative)?
   parseCleanupJobDetail({...e.authoritative,demoOnly:!production,productionWriteAuthorized:production},jobId,production):null;
 if(e.authoritative!==null&&!authoritative)throw invalid();
 const executionRequest=e.executionRequest===undefined||e.executionRequest===null?null:row(e.executionRequest,production);
 if(executionRequest&&(phase!=="prepare"||executionRequest.jobId!==jobId||executionRequest.phase!=="execute"))throw invalid();
 for(const x of [r,executionRequest]){
  if(!x)continue;
  if(x.phase==="execute"&&!authoritative)throw invalid();
  if(x.result&&(!authoritative||x.result.planDigest!==authoritative.job.planDigest))throw invalid();
  if(x.phase==="execute"&&x.result){
   const c=authoritative?.job.commit;
   if(authoritative?.job.status!=="committed"||!c||c.epoch!==x.result.epoch||c.changedDocuments!==x.result.changedDocuments)throw invalid();
  }
 }
 const playerNames=parseCleanupDisplayNames(e.playerNames,authoritative?.binding.playerIds??[]);
 return {request:r,authoritative,executionRequest,playerNames};
}


// Optional presentation-only metadata, scoped to the validated binding.
export function parseCleanupDisplayNames(value:unknown,ids:readonly string[]):CleanupDisplayName[]{
 if(!Array.isArray(value)||value.length>ids.length)return [];
 const names:CleanupDisplayName[]=[];
 for(const item of value){
  if(!record(item)||typeof item.playerId!=="string"||!ids.includes(item.playerId)||
     typeof item.name!=="string"||!item.name.trim()||item.name.length>321||
     names.some(n=>n.playerId===item.playerId))return [];
  names.push({playerId:item.playerId,name:item.name.trim()});
 }
 return names;
}
export function cleanupElapsed(createdAtMs:number,now:number):string{
 const seconds=Math.max(0,Math.floor((now-createdAtMs)/1000));
 return Math.floor(seconds/60)+" min "+String(seconds%60).padStart(2,"0")+" s";
}
