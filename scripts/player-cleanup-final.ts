// Local CLI only; never import into a Next route or client bundle.
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { execSync } from "node:child_process";
import { Firestore } from "firebase-admin/firestore";
import { parseCleanupPreviewSelection } from "../src/services/player/PlayerCleanupPreviewModel";
import { archiveFinal, restoreFinal, prepareFinal, batchIdOf, FINAL_EPOCH_PATH } from "../src/server/player/PlayerCleanupMaintenance";
import { assertFinalContext, assertApproval, acquireFinalLock, requireFinalLock, releaseFinalLock, type FinalContext, type FinalApproval } from "../src/server/player/PlayerCleanupMaintenanceGate";

function readJson(path:string){return JSON.parse(readFileSync(path,"utf8").replace(/^\uFEFF/,""));}
function must(value:unknown,code:string):asserts value{if(!value)throw Error(code);}
async function publicEpoch(){
 const r=await fetch("https://ludisleague.it/api/public/player-cleanup-epoch",{cache:"no-store",redirect:"error",signal:AbortSignal.timeout(15000)});
 must(r.ok&&r.headers.get("cache-control")?.includes("no-store"),"FINAL_PUBLIC_SYNC_NOT_VERIFIED");
 const j=await r.json() as {enabled?:unknown;epoch?:unknown};
 must(typeof j.enabled==="boolean"&&typeof j.epoch==="number"&&Number.isSafeInteger(j.epoch),"FINAL_PUBLIC_SYNC_NOT_VERIFIED");
 return j;
}
async function main(){
 const [command,file,approvalFile]=process.argv.slice(2);
 must(["plan","status","archive","restore","bootstrap"].includes(command),"FINAL_COMMAND_INVALID");
 must(process.env.LUDI_CLEANUP_FINAL_MODE==="maintenance"&&!process.env.FIRESTORE_EMULATOR_HOST&&!process.env.FIREBASE_AUTH_EMULATOR_HOST&&!process.env.VERCEL,"FINAL_MAINTENANCE_ONLY");
 const write=command==="archive"||command==="restore"||command==="bootstrap";
 const worker="ludi-cleanup-worker-20261218@ludi-os.iam.gserviceaccount.com";
 must(worker!==process.env.FIREBASE_ADMIN_CLIENT_EMAIL,"FINAL_WORKER_MUST_BE_SEPARATE");
 if(write)must(process.env.LUDI_CLEANUP_ENABLE_REAL_WRITE==="1" &&
   process.env.LUDI_CLEANUP_EXPECTED_WORKER_EMAIL===worker,"FINAL_WRITE_NOT_ENABLED");
 const ctx:FinalContext={mode:"production"};
 const selection=command==="bootstrap"?null:(()=>{const j=readJson(file);must(j.kind==="ludi-cleanup-selection-v1","FINAL_SELECTION_KIND");return parseCleanupPreviewSelection(j.competitionId,j.playerIds);})();
 if(write){must(approvalFile,"FINAL_APPROVAL_REQUIRED");const raw=readJson(approvalFile) as FinalApproval;
   ctx.approval={kind:raw.kind,projectId:raw.projectId,action:raw.action,digest:raw.digest,expiresAt:raw.expiresAt,writerIsolationEvidence:raw.writerIsolationEvidence,backupEvidence:raw.backupEvidence,publicVerificationEvidence:raw.publicVerificationEvidence};}
 // The command is a fixed literal, never derived from selection or environment.
 // No private key, no ADC fallback and no persistent token file.
 let token:string;
 try {
   token=execSync("gcloud auth print-access-token --account=antonioambrosio1989@gmail.com --impersonate-service-account=ludi-cleanup-worker-20261218@ludi-os.iam.gserviceaccount.com --project=ludi-os --quiet",
     {encoding:"utf8",stdio:["ignore","pipe","pipe"],timeout:60000}).trim();
 } catch { throw Error("FINAL_WORKER_TOKEN_UNAVAILABLE"); }
 must(token.length>30&&!/\s/.test(token),"FINAL_WORKER_TOKEN_INVALID");
 const {GoogleAuth,OAuth2Client}=require("google-auth-library");
 const client=new OAuth2Client();
 client.setCredentials({access_token:token});
 const auth=new GoogleAuth({projectId:"ludi-os",authClient:client});
 must(await auth.getClient()===client,"FINAL_WORKER_AUTH_MISMATCH");
 const base="https://firestore.googleapis.com/v1/projects/ludi-os/databases/";
 const probe=async (database:string)=>fetch(base+database+"/documents/players?pageSize=1",
   {headers:{Authorization:"Bearer "+token},redirect:"error",signal:AbortSignal.timeout(20000)});
 const allowed=await probe("default");
 must(allowed.ok,"FINAL_WORKER_DEFAULT_READ_DENIED");
 await allowed.body?.cancel();
 const denied=await probe("cleanup-restore-20261218");
 must(denied.status===403,"FINAL_WORKER_WRONG_DATABASE_SCOPE");
 await denied.body?.cancel();
 console.log("FINAL WORKER - default readable, test database denied");
 const db=new Firestore({projectId:"ludi-os",databaseId:"default",auth,preferRest:false} as ConstructorParameters<typeof Firestore>[0]);
 try{
   assertFinalContext(db,ctx);
   if(command==="plan"){
     console.log(JSON.stringify(await prepareFinal(db,ctx,selection!.competitionId,selection!.playerIds),null,2));return;
   }
   if(command==="status"){
     const [a,e,l]=await Promise.all([db.doc("playerCleanupFinalAudits/"+batchIdOf(selection!.playerIds)).get(),db.doc(FINAL_EPOCH_PATH).get(),db.doc("playerMergeLocks/global").get()]);
     console.log(JSON.stringify({batchId:batchIdOf(selection!.playerIds),status:a.exists?a.get("status"):"absent",epoch:e.get("epoch")??null,globalLock:l.exists,diagnosticOnly:true},null,2));return;
   }
   const action=command as "archive"|"restore"|"bootstrap";
   const digest=action==="bootstrap"?"INITIALIZE-EPOCH-1":action==="restore"?batchIdOf(selection!.playerIds):ctx.approval!.digest;
   must(action!=="archive"||/^[a-f0-9]{64}$/.test(digest),"FINAL_DIGEST_REQUIRED");
   assertApproval(db,ctx,action,digest);
   const publicBefore=await publicEpoch();
   const marker=await db.doc(FINAL_EPOCH_PATH).get();
   if(action==="bootstrap")must(!marker.exists&&publicBefore.enabled===false&&publicBefore.epoch===0,"FINAL_BOOTSTRAP_NOT_ALLOWED");
   else must(marker.exists&&marker.get("kind")==="cleanup-public-epoch-v1"&&publicBefore.enabled===true&&publicBefore.epoch===marker.get("epoch"),"FINAL_PUBLIC_SYNC_NOT_VERIFIED");
   must(stdin.isTTY&&stdout.isTTY,"FINAL_INTERACTIVE_CONFIRMATION_REQUIRED");
   const rl=createInterface({input:stdin,output:stdout});
   const challenge=action.toUpperCase()+" "+digest;
   let response:string;
   try{response=await rl.question("Conferma manutenzione reale con: "+challenge+"\n> ");}finally{rl.close();}
   must(response===challenge,"FINAL_CANCELLED");
   assertApproval(db,ctx,action,digest);
   if(action==="bootstrap"){
     const token=await acquireFinalLock(db,ctx,action,digest);
     try{await db.runTransaction(async tx=>{
       await requireFinalLock(db,ctx,tx,token,action,digest);
       const ref=db.doc(FINAL_EPOCH_PATH);
       must(!(await tx.get(ref)).exists,"FINAL_EPOCH_EXISTS");
       tx.create(ref,{kind:"cleanup-public-epoch-v1",epoch:1,transition:"bootstrap"});
     });}finally{await releaseFinalLock(db,ctx,token);}
     console.log("MARKER INITIALIZED. Keep maintenance; public sync still needs separate activation and validation.");return;
   }
   if(action==="archive")console.log(JSON.stringify(await archiveFinal(db,ctx,selection!.competitionId,selection!.playerIds,digest),null,2));
   else await restoreFinal(db,ctx,selection!.playerIds);
   const after=await db.doc(FINAL_EPOCH_PATH).get(),visible=await publicEpoch();
   must(after.get("epoch")===Number(publicBefore.epoch)+1&&visible.enabled===true&&visible.epoch===after.get("epoch"),"FINAL_COMMIT_REQUIRES_PUBLIC_VERIFICATION");
   console.log("FINAL TRANSACTION COMPLETED. Keep maintenance until real browser and data checks are complete.");
 }finally{await db.terminate();}
}
main().catch(e=>{console.error(e instanceof Error?e.message:"FINAL_FAILED");console.error("Do not retry mutations or lift maintenance before checking the audit and public state.");process.exitCode=1;});
