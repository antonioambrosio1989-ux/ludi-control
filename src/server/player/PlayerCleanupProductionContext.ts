import type {Firestore,Transaction} from "firebase-admin/firestore";
// Both identities use the same explicitly enabled DB; a web identity never
// acquires the worker capability. No fallback from either context to demo.
export const PRODUCTION_JOB="ludi-cleanup-autonomous-prod";
export const PRODUCTION_WORKER="ludi-cleanup-worker-prod@ludi-os.iam.gserviceaccount.com";
export const PRODUCTION_GATE="playerCleanupAutonomousJobs/__production_gate";
type Role="web"|"worker";
const registered=new WeakMap<Firestore,Role>();
function safeEnvironment(){
 const e=process.env;
 return e.NODE_ENV==="production"&&!e.FIRESTORE_EMULATOR_HOST&&!e.FIREBASE_AUTH_EMULATOR_HOST&&
 !e.LUDI_CLEANUP_AUTONOMOUS_DEMO&&!e.LUDI_CLEANUP_AUTONOMOUS_REHEARSAL&&!e.LUDI_CLEANUP_FINAL_MODE;
}
function database(db:Firestore){return Reflect.get(db,"projectId")==="ludi-os"&&Reflect.get(db,"databaseId")==="default";}
export function productionWebConfigured(){
 const e=process.env;
 return safeEnvironment()&&e.VERCEL==="1"&&e.VERCEL_ENV==="production"&&e.LUDI_CLEANUP_AUTONOMOUS_REAL_WEB==="a12"&&!e.CLOUD_RUN_JOB;
}
function workerConfigured(){
 const e=process.env;
 return safeEnvironment()&&!e.VERCEL&&!e.GOOGLE_APPLICATION_CREDENTIALS&&!e.FIREBASE_ADMIN_PRIVATE_KEY&&
 e.LUDI_CLEANUP_AUTONOMOUS_REAL_WORKER==="a12"&&e.CLOUD_RUN_JOB===PRODUCTION_JOB&&
 e.CLOUD_RUN_TASK_INDEX==="0"&&e.CLOUD_RUN_TASK_COUNT==="1"&&e.CLOUD_RUN_TASK_ATTEMPT==="0"&&
 /^ludi-cleanup-autonomous-prod-[a-z0-9]{5,32}$/.test(e.CLOUD_RUN_EXECUTION??"")&&process.argv.length===2;
}
export function registerProductionWeb(db:Firestore){
 if(!productionWebConfigured()||!database(db))throw Error("AUTONOMOUS_PRODUCTION_DENIED");
 registered.set(db,"web");
}
async function metadata(path:string){
 const r=await fetch("http://metadata.google.internal/computeMetadata/v1/"+path,
 {headers:{"Metadata-Flavor":"Google"},redirect:"error",signal:AbortSignal.timeout(10000)});
 if(!r.ok||r.headers.get("Metadata-Flavor")!=="Google")throw Error("AUTONOMOUS_PRODUCTION_DENIED");
 return (await r.text()).trim();
}
export async function registerProductionWorker(db:Firestore){
 if(!workerConfigured()||!database(db))throw Error("AUTONOMOUS_PRODUCTION_DENIED");
 const [project,number,email]=await Promise.all([metadata("project/project-id"),metadata("project/numeric-project-id"),metadata("instance/service-accounts/default/email")]);
 if(project!=="ludi-os"||number!=="677217641135"||email!==PRODUCTION_WORKER)throw Error("AUTONOMOUS_PRODUCTION_DENIED");
 registered.set(db,"worker");
}
export function productionRole(db:Firestore):Role|undefined{
 const role=registered.get(db);
 if(role&&(!database(db)||(role==="web"?!productionWebConfigured():!workerConfigured())))throw Error("AUTONOMOUS_PRODUCTION_DENIED");
 return role;
}
// Every production operation must read this explicit operator switch. The
// decisive commit checks it as a transaction read dependency.
export async function assertProductionEnabled(db:Firestore,tx:Transaction){
 if(!productionRole(db))return;
 const gate=await tx.get(db.doc(PRODUCTION_GATE));
 if(!gate.exists||gate.get("kind")!=="cleanup-autonomous-production-v1"||
 gate.get("version")!=="a12"||gate.get("enabled")!==true||gate.get("database")!=="default")
 throw Error("AUTONOMOUS_PRODUCTION_DISABLED");
}
