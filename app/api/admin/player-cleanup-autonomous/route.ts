import "server-only";
import type { NextRequest } from "next/server";
import { parseCleanupPreviewSelection } from "@/src/services/player/PlayerCleanupPreviewModel";
import { DEMO_PROJECT } from "@/src/services/player/playerMergeSafety";
import {
  assertAutonomousJobDemo, cancelJob, getStoredJob, listStoredJobs,
} from "@/src/server/player/PlayerCleanupAutonomousJobs";
import { prepareArchiveJob } from "@/src/server/player/PlayerCleanupAutonomousArchive";
import { prepareRestoreJob } from "@/src/server/player/PlayerCleanupAutonomousRestore";
import { confirmStoredJob, runStoredJob, recoverStoredJob } from "@/src/server/player/PlayerCleanupAutonomousStored";

import { dispatchFixedCleanupRequest, enqueueCleanupRequest, getCleanupRequest, getCleanupRequestStatus, listCleanupRequests } from "@/src/server/player/PlayerCleanupAutonomousDispatch";

import {productionWebConfigured,registerProductionWeb,assertProductionEnabled} from "@/src/server/player/PlayerCleanupProductionContext";
import {loadCleanupDisplayNames} from "@/src/server/player/PlayerCleanupDisplayNames";
import {fixedProductionLauncher} from "@/src/server/player/PlayerCleanupProductionLauncher";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=120;

const respond=(body:object,status=200)=>Response.json(
  {...body,demoOnly:!productionWebConfigured(),productionWriteAuthorized:productionWebConfigured()&&status<400},
  {status,headers:{"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}}
);
const invalid=()=>new Error("API_INVALID_REQUEST");
const id=(value:unknown):value is string=>typeof value==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const digest=(value:unknown):value is string=>typeof value==="string"&&/^[0-9a-f]{64}$/.test(value);

// Production returns 404 before importing/initializing Firebase credentials.
// This gate is strictly additive to the unchanged engine's emulator gate.
function enabled(){
  if(productionWebConfigured())return true;
  const e=process.env;
  return e.NODE_ENV==="test"&&!e.LUDI_CLEANUP_AUTONOMOUS_REHEARSAL&&e.LUDI_CLEANUP_AUTONOMOUS_API_DEMO==="1"&&
    e.LUDI_CLEANUP_AUTONOMOUS_DEMO==="1"&&e.LUDI_CLEANUP_FINAL_DEMO==="1"&&
    e.LUDI_PLAYER_MERGE_ENABLED==="true"&&e.LUDI_PLAYER_MERGE_V3_DEMO==="true"&&
    e.GCLOUD_PROJECT===DEMO_PROJECT&&e.GOOGLE_CLOUD_PROJECT===DEMO_PROJECT&&
    e.FIREBASE_ADMIN_PROJECT_ID===DEMO_PROJECT&&e.FIRESTORE_EMULATOR_HOST==="127.0.0.1:8188"&&
    e.FIREBASE_AUTH_EMULATOR_HOST==="127.0.0.1:9198"&&!e.VERCEL&&!e.LUDI_CLEANUP_FINAL_MODE;
}
async function authorize(request:NextRequest){
  const {adminDb}=await import("@/src/lib/firebaseAdmin");
  if(productionWebConfigured()){
    if(request.nextUrl.hostname!=="control.ludisleague.it"||
      (request.method==="POST"&&request.headers.get("origin")!=="https://control.ludisleague.it"))throw Error("FORBIDDEN");
  }else assertAutonomousJobDemo(adminDb);
  const {requireAdminApi}=await import("@/src/lib/requireAdminApi");
  const {uid}=await requireAdminApi(request,true);
  if(productionWebConfigured()){
    registerProductionWeb(adminDb);
    await adminDb.runTransaction(tx=>assertProductionEnabled(adminDb,tx));
  }
  return {db:adminDb,actor:uid};
}
function asyncDemo(){return productionWebConfigured()||process.env.LUDI_CLEANUP_ASYNC_API_DEMO==="1";}
function failure(error:unknown){
  const code=error instanceof Error?error.message:"";
  if(code==="UNAUTHORIZED")return respond({error:code},401);
  // Do not distinguish unauthorized ownership from a nonexistent job.
  if(code==="JOB_FORBIDDEN"||code==="JOB_NOT_FOUND"||code==="DISPATCH_NOT_FOUND")return respond({error:"JOB_NOT_AVAILABLE"},404);
  if(code==="FORBIDDEN")return respond({error:code},403);
  if(["API_INVALID_REQUEST","PREVIEW_INVALID_SELECTION","JOB_INVALID_ID","JOB_INVALID_BINDING","FINAL_SYNTHETIC_ONLY","DISPATCH_INVALID_ID","DISPATCH_INVALID_PAYLOAD"].includes(code))
    return respond({error:code},400);
  if(["JOB_EXPIRED","JOB_BINDING_MISMATCH","JOB_INVALID_STATE","JOB_PAYLOAD_MISSING","FINAL_PLAN_CHANGED","FINAL_RESTORE_PLAN_CHANGED","E7_RESTORE_CONFLICT","FINAL_RESTORE_COMPETITION_MISMATCH","JOB_RECOVERY_WITNESS_CHANGED","JOB_RECOVERY_WITNESS_MISSING","DISPATCH_BINDING_MISMATCH","DISPATCH_JOB_ALREADY_EXISTS","DISPATCH_REVIEW_REQUIRED","DISPATCH_EXPIRED"].includes(code))
    return respond({error:code},409);
  // No raw Firestore paths, exception strings or internal tokens in HTTP errors.
  return respond({error:"CLEANUP_OPERATION_UNAVAILABLE",checkJobStatus:true},503);
}
async function body(request:NextRequest):Promise<Record<string,unknown>>{
  if(request.nextUrl.searchParams.size!==0 ||
     request.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json"||!request.body)throw invalid();
  const max=8192;
  const length=request.headers.get("content-length");
  if(length!==null&&(!/^\d+$/.test(length)||Number(length)>max))throw invalid();
  const reader=request.body.getReader();
  const chunks:Uint8Array[]=[];let total=0;
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      total+=value.byteLength;
      if(total>max){await reader.cancel();throw invalid();}
      chunks.push(value);
    }
  }finally{reader.releaseLock();}
  let parsed:unknown;
  try{parsed=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks)));}catch{throw invalid();}
  if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))throw invalid();
  return parsed as Record<string,unknown>;
}
function exact(v:Record<string,unknown>,keys:string[]){
  if(Object.keys(v).length!==keys.length||keys.some(k=>!Object.hasOwn(v,k)))throw invalid();
}

export async function GET(request:NextRequest){
  if(!enabled())return respond({error:"NOT_FOUND"},404);
  try{
    const {db,actor}=await authorize(request);
    const p=request.nextUrl.searchParams;
    if(p.size===0)return respond(await listStoredJobs(db,actor));
    if(asyncDemo()&&p.get("view")==="requests"){
      if(p.size===1)return respond(await listCleanupRequests(db,actor));
      const after=p.get("afterRequest");
      if(p.size===2&&after)return respond(await listCleanupRequests(db,actor,after));
      throw invalid();
    }
    if(asyncDemo()&&p.size===2&&id(p.get("jobId"))){
      const phase=p.get("phase"),jobId=p.get("jobId")!;
      if(phase==="prepare"||phase==="execute"){
        const status=await getCleanupRequestStatus(db,actor,jobId,phase);
        // Enrich ONLY the already ownership-checked detail. Display data never authorizes mutations.
        const playerNames=status.authoritative
          ?await loadCleanupDisplayNames(db,status.authoritative.binding).catch(()=>[])
          :[];
        if(phase==="execute")return respond({...status,playerNames});
        // Detect an existing execution request on reload; never offer a second dispatch.
        let executionRequest=null;
        try{executionRequest=await getCleanupRequest(db,actor,jobId,"execute");}
        catch(error){if(!(error instanceof Error)||error.message!=="DISPATCH_NOT_FOUND")throw error;}
        return respond({...status,executionRequest,playerNames});
      }
    }
    if(p.size!==1)throw invalid();
    const jobId=p.get("jobId"),afterId=p.get("afterId");
    if(id(jobId))return respond(await getStoredJob(db,actor,jobId));
    if(id(afterId))return respond(await listStoredJobs(db,actor,afterId));
    throw invalid();
  }catch(error){return failure(error);}
}

export async function POST(request:NextRequest){
  if(productionWebConfigured()&&process.env.LUDI_LEGACY_CLEANUP_RETIRED==="1")return respond({error:"LEGACY_CLEANUP_RETIRED"},410);
  if(!enabled())return respond({error:"NOT_FOUND"},404);
  try{
    const {db,actor}=await authorize(request);
    const v=await body(request);
    const jobId=v.jobId;
    if(!id(jobId))throw invalid();
    switch(v.operation){
      case "dispatchPrepare":{
        if(!asyncDemo())throw invalid();
        exact(v,["operation","jobId","action","competitionId","playerIds"]);
        if(v.action!=="archive"&&v.action!=="restore")throw invalid();
        const selection=parseCleanupPreviewSelection(v.competitionId,v.playerIds);
        const input={phase:"prepare",action:v.action,...selection} as const;
        return respond({request:productionWebConfigured()?await dispatchFixedCleanupRequest(db,actor,jobId,input,await fixedProductionLauncher(request)):await enqueueCleanupRequest(db,actor,jobId,input)},202);
      }
      case "dispatchExecute":{
        if(!asyncDemo())throw invalid();
        exact(v,["operation","jobId","planDigest"]);
        if(!digest(v.planDigest))throw invalid();
        const input={phase:"execute" as const,planDigest:v.planDigest};
        return respond({request:productionWebConfigured()?await dispatchFixedCleanupRequest(db,actor,jobId,input,await fixedProductionLauncher(request)):await enqueueCleanupRequest(db,actor,jobId,input)},202);
      }
      case "prepare":{
        if(asyncDemo())throw invalid();
        exact(v,["operation","jobId","action","competitionId","playerIds"]);
        if(v.action!=="archive"&&v.action!=="restore")throw invalid();
        const selection=parseCleanupPreviewSelection(v.competitionId,v.playerIds);
        const result=v.action==="archive"
          ?await prepareArchiveJob(db,actor,jobId,selection.competitionId,selection.playerIds)
          :await prepareRestoreJob(db,actor,jobId,selection.competitionId,selection.playerIds);
        return respond(result);
      }
      case "confirm":{
        exact(v,["operation","jobId","planDigest"]);
        if(!digest(v.planDigest))throw invalid();
        return respond({job:await confirmStoredJob(db,actor,jobId,v.planDigest)});
      }
      case "execute":{
        if(asyncDemo())throw invalid();
        exact(v,["operation","jobId"]);
        return respond({job:await runStoredJob(db,actor,jobId)});
      }
      case "cancel":{
        exact(v,["operation","jobId"]);
        return respond({job:await cancelJob(db,actor,jobId)});
      }
      case "recover":{
        exact(v,["operation","jobId","planDigest"]);
        if(!digest(v.planDigest))throw invalid();
        const stored=await getStoredJob(db,actor,jobId);
        if(stored.binding.planDigest!==v.planDigest)throw Error("JOB_BINDING_MISMATCH");
        return respond({job:await recoverStoredJob(db,actor,jobId)});
      }
      default:throw invalid();
    }
  }catch(error){return failure(error);}
}
