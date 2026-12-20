import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { DEMO_PROJECT } from "../src/services/player/playerMergeSafety";
import { assertAutonomousJobDemo } from "../src/server/player/PlayerCleanupAutonomousJobs";
import { processCleanupRequest } from "../src/server/player/PlayerCleanupAutonomousDispatch";

// Separate process, no caller UID, Firebase token, selection or digest in argv.
// This entrypoint cannot run on Cloud Run or against production.
async function main(){
  const e=process.env;
  if(e.NODE_ENV!=="test"||e.GCLOUD_PROJECT!==DEMO_PROJECT||e.GOOGLE_CLOUD_PROJECT!==DEMO_PROJECT||
    e.FIREBASE_ADMIN_PROJECT_ID!==DEMO_PROJECT||e.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:8188"||
    e.FIREBASE_AUTH_EMULATOR_HOST!=="127.0.0.1:9198"||e.LUDI_CLEANUP_AUTONOMOUS_DEMO!=="1"||
    e.LUDI_CLEANUP_FINAL_DEMO!=="1"||e.LUDI_CLEANUP_AUTONOMOUS_REHEARSAL||e.LUDI_CLEANUP_FINAL_MODE||
    e.VERCEL||e.CLOUD_RUN_JOB||e.K_SERVICE||e.GOOGLE_APPLICATION_CREDENTIALS||e.LUDI_CLEANUP_ENABLE_REAL_WRITE)
    throw Error("DISPATCH_WORKER_DEMO_ONLY");
  const [id,phase,...extra]=process.argv.slice(2);
  if(extra.length||!id||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)||
    (phase!=="prepare"&&phase!=="execute"))throw Error("DISPATCH_WORKER_INVALID_ARGUMENT");
  const app=initializeApp({projectId:DEMO_PROJECT},"cleanup-dispatch-worker");
  const db=getFirestore(app,"default");
  try{
    assertAutonomousJobDemo(db);
    const result=await processCleanupRequest(db,id,phase);
    console.log(JSON.stringify({kind:"CLEANUP_DISPATCH_WORKER_DEMO",jobId:id,phase,status:result.status,productionWriteAuthorized:false}));
  }finally{await db.terminate();await deleteApp(app);}
}
void main().catch(error=>{
  const code=error instanceof Error&&/^(DISPATCH_WORKER_DEMO_ONLY|DISPATCH_WORKER_INVALID_ARGUMENT|DISPATCH_REVIEW_REQUIRED|DISPATCH_EXPIRED)$/.test(error.message)?error.message:"DISPATCH_WORKER_FAILED";
  console.error(code);process.exitCode=1;
});
