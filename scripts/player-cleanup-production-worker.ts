import {initializeApp,applicationDefault,deleteApp} from "firebase-admin/app";
import {getFirestore} from "firebase-admin/firestore";
import {registerProductionWorker,assertProductionEnabled} from "../src/server/player/PlayerCleanupProductionContext";
import {processFixedCleanupExecution} from "../src/server/player/PlayerCleanupAutonomousDispatch";
async function main(){
 const app=initializeApp({projectId:"ludi-os",credential:applicationDefault()},"cleanup-autonomous-production");
 const db=getFirestore(app,"default");
 try{
  await registerProductionWorker(db);
  await db.runTransaction(tx=>assertProductionEnabled(db,tx));
  const result=await processFixedCleanupExecution(db,process.env.CLOUD_RUN_EXECUTION??"");
  if(result.status!=="succeeded"||result.productionWriteAuthorized!==true)throw Error("AUTONOMOUS_WORKER_FAILED");
  console.log(JSON.stringify({kind:"LUDI_CLEANUP_PRODUCTION",jobId:result.jobId,phase:result.phase,status:result.status,epoch:result.result?.epoch??null}));
 }finally{await db.terminate();await deleteApp(app);}
}
void main().catch(()=>{console.error("AUTONOMOUS_WORKER_FAILED - inspect durable ledger, do not replay");process.exitCode=1;});
