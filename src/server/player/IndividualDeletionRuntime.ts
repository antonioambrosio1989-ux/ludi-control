import "server-only";
import {getApps} from "firebase-admin/app";
import {adminDb} from "@/src/lib/firebaseAdmin";
import {acquireIndividualProductionFence,assertIndividualLegacyGateRetired,INDIVIDUAL_LEGACY_GATE} from "./IndividualDeletionCooperativeFence";
import {PLAYER_WRITE_MUTEX} from "./PlayerWriteCoordination";
import {createIndividualProductionRestReader} from "../../services/player/IndividualDeletionProductionRestReader";
import {createRecursiveList,verifyRecursiveSnapshot} from "./IndividualDeletionRecursiveSnapshot.mjs";
import {readIndividualFirestoreInventory} from "../../services/player/IndividualDeletionInventoryReader";
import {decodeIndividualFirestoreDocument} from "../../services/player/IndividualDeletionFirestoreCodec";
import {prepareIndividualAtomicDeletionLocal,prepareIndividualAtomicRestoreLocal} from "../../services/player/IndividualDeletionAtomicPlan";
import {deriveIndividualDeletionEvidence} from "../../services/player/IndividualDeletionTrustedEvidence";
import {previewIndividualProductionCommit} from "../../services/player/IndividualDeletionProductionCommitPreview";
import {individualLegacyLedgerPaths} from "../../services/player/IndividualDeletionLegacyLedger";
import {readIndividualTicket,signIndividualTicket} from "./IndividualDeletionRuntimeProtocol";
import {dispatchIndividualAtomicCommit,type AtomicTransport} from "./IndividualDeletionRuntimeTransaction";
import type {DeletionMode} from "../../services/player/IndividualPlayerDeletionPolicy";
const prefix="projects/ludi-os/databases/default/documents/";
const base="https://firestore.googleapis.com/v1/"+prefix.slice(0,-1);
export function individualExecutionEnabled(){
 const e=process.env;
 return e.NODE_ENV==="production"&&e.VERCEL==="1"&&e.VERCEL_ENV==="production"&&e.FIREBASE_ADMIN_PROJECT_ID==="ludi-os"&&
 e.LUDI_INDIVIDUAL_DELETION_ENABLED==="final9"&&e.LUDI_INDIVIDUAL_FENCE_APPROVED==="a2-final9"&&e.LUDI_LEGACY_CLEANUP_RETIRED==="1"&&
 /^[a-fA-F0-9]{64}$/.test(e.LUDI_INDIVIDUAL_TICKET_SECRET??"")&&!e.FIRESTORE_EMULATOR_HOST&&!e.FIREBASE_AUTH_EMULATOR_HOST&&!e.K_SERVICE&&!e.CLOUD_RUN_JOB;
}
const secret=()=>process.env.LUDI_INDIVIDUAL_TICKET_SECRET??"";
async function credentials(){
 if(!individualExecutionEnabled())throw Error("F9_DISABLED");
 const c=getApps()[0]?.options.credential;
 if(!c)throw Error("F9_CREDENTIAL");
 return (await c.getAccessToken()).access_token;
}
async function snapshot(token:string,actor:string){
 const reader=createIndividualProductionRestReader(token,80,true);
 const result=await verifyRecursiveSnapshot({reader,list:createRecursiveList(token,true),read:readIndividualFirestoreInventory,decode:decodeIndividualFirestoreDocument,readTime:await reader.acquireSnapshot(),timeoutMs:150000});
 if(result.status!=="VERIFIED")throw Error("F9_SNAPSHOT");
 const i=result.inventory;
 assertIndividualLegacyGateRetired(i.documents.find(d=>d.path===INDIVIDUAL_LEGACY_GATE)?.data);
 individualLegacyLedgerPaths(i);
 if(!i.documents.some(d=>d.path==="admins/"+actor&&d.data.active===true))throw Error("F9_ADMIN");
 return i;
}
export async function prepareIndividualRuntime(actor:string,selection:{kind:"delete";competitionId:string;playerId:string;mode:DeletionMode}|{kind:"restore";competitionId:string;archiveId:string}){
 const i=await snapshot(await credentials(),actor);
 if(i.documents.some(d=>d.path===PLAYER_WRITE_MUTEX))throw Error("F9_BUSY");
 const now=Date.now();
 const p=selection.kind==="delete"?prepareIndividualAtomicDeletionLocal(i,deriveIndividualDeletionEvidence(i,selection.competitionId,selection.playerId),selection.mode,actor,now):prepareIndividualAtomicRestoreLocal(i,selection.archiveId,selection.competitionId,actor,now);
 if(!("ticket" in p)||!p.ticket)return {status:"REVIEW",reason:"PIANO_NON_VERIFICABILE"};
 const t=p.ticket;
 return {status:"PREPARED",ticket:signIndividualTicket(t,secret()),expiresAtMs:t.intent.expiresAtMs,
  ...(t.kind==="delete"?{classification:t.intent.classification,documentCount:t.intent.documentCount,playerName:t.intent.playerName}:{})};
}
async function releaseOwned(token:string,action:"archive"|"restore"){
 await adminDb.runTransaction(async tx=>{
  const ref=adminDb.doc(PLAYER_WRITE_MUTEX),row=await tx.get(ref);
  if(!row.exists||row.get("token")!==token||row.get("action")!==action)throw Error("F9_MUTEX");
  // Release only our lock after a confirmed pre-dispatch failure.
  tx.delete(ref);
 });
}
export async function executeIndividualRuntime(actor:string,signed:unknown,word:unknown){
 const token=await credentials(),t=readIndividualTicket(signed,actor,word,Date.now(),secret());
 const action=t.kind==="delete"?"archive":"restore";
 let lock:string;
 try{lock=await acquireIndividualProductionFence(adminDb,actor,action);}catch{return {status:"REVIEW",reason:"FENCE_NON_ACQUISITO"};}
 let dispatchStarted=false;
 try{
  const i=await snapshot(token,actor);
  const p=previewIndividualProductionCommit({inventory:i,token:lock,action},t,actor,String(word),Date.now());
  if(p.status!=="PRODUCTION_COMMIT_PREVIEW_LOCAL"){await releaseOwned(lock,action);return {status:"REVIEW",reason:"PIANO_CAMBIATO"};}
  const dependencies=[INDIVIDUAL_LEGACY_GATE,"admins/"+actor,PLAYER_WRITE_MUTEX].map(path=>{
   const d=i.documents.find(x=>x.path===path);if(!d)throw Error("F9_DEPENDENCY");
   // Google returns 6 fractional digits for updateTime; use canonical RFC3339 normalization for comparison.
   return {name:prefix+path,updateTime:d.updateTime.replace(/000Z$/,"Z")};
  });
  const post:AtomicTransport=async(method,body)=>{
   const res=await fetch(base+":"+method,{method:"POST",signal:AbortSignal.timeout(20000),redirect:"error",cache:"no-store",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify(body)});
   if(!res.ok)throw Error("F9_HTTP");
   if(method==="rollback")return {};
   const raw:unknown=await res.json();
   if(method==="batchGet"&&Array.isArray(raw))for(const r of raw)if(typeof r?.found?.updateTime==="string")r.found.updateTime=decodeIndividualFirestoreDocument(r.found,{projectId:"ludi-os",databaseId:"default"}).updateTime.replace(/000Z$/,"Z");
   return raw;
  };
  dispatchStarted=true;
  const result=await dispatchIndividualAtomicCommit(post,p.request.writes,dependencies,()=>individualExecutionEnabled()&&Date.now()<t.intent.expiresAtMs);
  if(result==="COMMITTED")return {status:"COMMITTED",archiveId:p.archiveId};
  if(result==="UNKNOWN")return {status:"UNKNOWN",reason:"VERIFICA_MANUALE_NECESSARIA"};
  await releaseOwned(lock,action);
  return {status:"REVIEW",reason:"TRANSAZIONE_NON_INVIATA"};
 }catch{
  if(!dispatchStarted){try{await releaseOwned(lock,action);return {status:"REVIEW",reason:"PIANO_NON_VERIFICABILE"};}catch{/* ambiguous lock release */}}
  // Fail closed on any ambiguous error. Never automatically release an unknown commit.
  return {status:"UNKNOWN",reason:"VERIFICA_MANUALE_NECESSARIA"};
 }
}
