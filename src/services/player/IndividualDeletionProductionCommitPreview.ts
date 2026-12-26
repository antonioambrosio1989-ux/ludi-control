/** FINAL8: internal, no I/O. The production-shaped request is never dispatched.
 * Full inventory and ticket must originate on the server. No browser input.
 * The cooperative fence is not a guarantee against external privileged writers.
 */
import {prepareIndividualAtomicDeletionLocal,prepareIndividualAtomicRestoreLocal,proposeIndividualAtomicDeletionLocal,proposeIndividualAtomicRestoreLocal} from "./IndividualDeletionAtomicPlan";
import {projectIndividualCooperativeFence,INDIVIDUAL_EMULATOR_MUTEX,type IndividualEmulatorFence} from "./IndividualDeletionEmulatorFence";
import {individualLegacyLedgerPaths} from "./IndividualDeletionLegacyLedger";
import {deriveIndividualDeletionEvidence} from "./IndividualDeletionTrustedEvidence";
import type {DeletionMode} from "./IndividualPlayerDeletionPolicy";
type Inventory=IndividualEmulatorFence["inventory"];
type Ticket=Extract<ReturnType<typeof prepareIndividualAtomicDeletionLocal>|ReturnType<typeof prepareIndividualAtomicRestoreLocal>,{ticket:unknown}>["ticket"];
const scope={projectId:"ludi-os",databaseId:"default"} as const;
const gate="playerCleanupAutonomousJobs/__production_gate";
const prefix="projects/ludi-os/databases/default/documents/";
const flags={internalOnly:true,productionWriteAuthorized:false,automaticRetry:false,requiresCutoverVerification:true} as const;
function need(x:unknown,reason:string):asserts x{if(!x)throw Error(reason);}
function trusted(f:IndividualEmulatorFence,actor:string){
 need(/^[A-Za-z0-9_-]{1,128}$/.test(actor),"F8_ACTOR");
 const {inventory:i,lockVersion}=projectIndividualCooperativeFence(f,scope);
 need(i.documents.some(d=>d.path===gate),"F8_GATE");
 individualLegacyLedgerPaths(i);
 need(i.documents.some(d=>d.path==="admins/"+actor&&d.data.active===true),"F8_ADMIN");
 return {i,lockVersion};
}
export function prepareIndividualProductionPreview(f:IndividualEmulatorFence,actor:string,nowMs:number,selection:{kind:"delete";playerId:string;competitionId:string;mode:DeletionMode}|{kind:"restore";archiveId:string;competitionId:string}){
 try{
  const {i}=trusted(f,actor);
  need(f.action===(selection.kind==="delete"?"archive":"restore"),"F8_ACTION");
  const p=selection.kind==="delete"?prepareIndividualAtomicDeletionLocal(i,deriveIndividualDeletionEvidence(i,selection.competitionId,selection.playerId),selection.mode,actor,nowMs):prepareIndividualAtomicRestoreLocal(i,selection.archiveId,selection.competitionId,actor,nowMs);
  return {...p,...flags};
 }catch{return {status:"REVIEW" as const,reason:"F8_EVIDENCE_OR_FENCE",...flags};}
}
export function previewIndividualProductionCommit(f:IndividualEmulatorFence,ticket:Ticket,actor:string,confirmation:string,nowMs:number){
 try{
  const {i,lockVersion}=trusted(f,actor);
  const c={actorId:actor,confirmation,digest:ticket.digest,nowMs};
  need(f.action===(ticket.kind==="delete"?"archive":"restore"),"F8_ACTION");
  // Recompute the server plan from the freshly fenced inventory; never accept writes.
  const plan=ticket.kind==="delete"?proposeIndividualAtomicDeletionLocal(i,deriveIndividualDeletionEvidence(i,ticket.intent.competitionId,ticket.intent.playerId),ticket.intent.mode,ticket,c):proposeIndividualAtomicRestoreLocal(i,ticket,c);
  if(plan.status!=="ATOMIC_WRITE_PLAN_LOCAL")return {status:"REVIEW" as const,reason:plan.status,...flags};
  const seen=new Set<string>(),before=new Map(i.documents.map(d=>[prefix+d.path,d]));
  const writes=plan.writes.map(w=>{
   const update=w.update as Record<string,unknown>|undefined;
   const name="delete" in w?w.delete:update?.name;
   need(typeof name==="string"&&name.startsWith(prefix)&&!seen.has(name)&&name!==prefix+gate&&name!==prefix+INDIVIDUAL_EMULATOR_MUTEX,"F8_SCOPE");
   need(!name.startsWith(prefix+"admins/"),"F8_PROTECTED");
   seen.add(name);
   const doc=before.get(name),pre=w.currentDocument as Record<string,unknown>;
   need(pre&&typeof pre==="object","F8_PRECONDITION");
   need(doc?Object.keys(pre).length===1&&"updateTime" in pre&&pre.updateTime===doc.updateTime:Object.keys(pre).length===1&&"exists" in pre&&pre.exists===false&&!("delete" in w),"F8_PRECONDITION");
   return w;
  });
  const request={writes:[...writes,{delete:prefix+INDIVIDUAL_EMULATOR_MUTEX,currentDocument:{updateTime:lockVersion}}]};
  need(request.writes.length<=400&&Buffer.byteLength(JSON.stringify(request))<=6*1024*1024,"F8_LIMIT");
  return {status:"PRODUCTION_COMMIT_PREVIEW_LOCAL" as const,archiveId:plan.archiveId,request,...flags};
 }catch{return {status:"REVIEW" as const,reason:"F8_EVIDENCE_OR_FENCE",...flags};}
}
