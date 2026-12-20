import {test,expect,vi,afterEach} from "vitest";
import type {Firestore,Transaction} from "firebase-admin/firestore";
import {registerProductionWeb,registerProductionWorker,productionRole,productionWebConfigured,assertProductionEnabled,PRODUCTION_GATE} from "../src/server/player/PlayerCleanupProductionContext";
import {assertAutonomousJobWorker,assertAutonomousJobIds} from "../src/server/player/PlayerCleanupAutonomousJobs";
import {enqueueCleanupRequest,processFixedCleanupExecution} from "../src/server/player/PlayerCleanupAutonomousDispatch";
import {parseDispatchDetail} from "../src/services/player/PlayerCleanupAsyncClient";
afterEach(()=>vi.unstubAllEnvs());
function web(){
 for(const key of ["FIRESTORE_EMULATOR_HOST","FIREBASE_AUTH_EMULATOR_HOST","LUDI_CLEANUP_AUTONOMOUS_DEMO","LUDI_CLEANUP_AUTONOMOUS_REHEARSAL","LUDI_CLEANUP_FINAL_MODE","CLOUD_RUN_JOB"])vi.stubEnv(key,undefined);
 vi.stubEnv("NODE_ENV","production");vi.stubEnv("VERCEL","1");vi.stubEnv("VERCEL_ENV","production");vi.stubEnv("LUDI_CLEANUP_AUTONOMOUS_REAL_WEB","a12");
}
const fakeDb=()=>({projectId:"ludi-os",databaseId:"default",doc:(path:string)=>path} as unknown as Firestore);
test("production flags do not make a web process a worker, nor enable demo transport",async()=>{
 web();const db=fakeDb();
 expect(productionWebConfigured()).toBe(true);
 expect(productionRole(db)).toBeUndefined();
 expect(()=>registerProductionWeb({...db,databaseId:"cleanup-test"} as unknown as Firestore)).toThrow();
 registerProductionWeb(db);
 expect(productionRole(db)).toBe("web");
 expect(()=>assertAutonomousJobWorker(db)).toThrow("AUTONOMOUS_WORKER_ONLY");
 await expect(registerProductionWorker(db)).rejects.toThrow("AUTONOMOUS_PRODUCTION_DENIED");
 await expect(processFixedCleanupExecution(db,"ludi-cleanup-autonomous-prod-abcde",0)).rejects.toThrow("AUTONOMOUS_WORKER_ONLY");
 await expect(enqueueCleanupRequest(db,"alice","00000000-0000-4000-8000-000000000001",{phase:"prepare",action:"archive",competitionId:"league-one",playerIds:["real-id"]})).rejects.toThrow("AUTONOMOUS_FIXED_ONLY");
 expect(()=>assertAutonomousJobIds(db,["cleanup-rehearsal-a"])).toThrow("FINAL_SYNTHETIC_ONLY");
 expect(assertAutonomousJobIds(db,["real-id"])).toBe("production");
 vi.stubEnv("LUDI_CLEANUP_AUTONOMOUS_REAL_WEB",undefined);
 expect(()=>productionRole(db)).toThrow("AUTONOMOUS_PRODUCTION_DENIED");
});
test("operator switch is a transactional dependency and fails closed",async()=>{
 web();const db=fakeDb();registerProductionWeb(db);
 let data:Record<string,unknown>|null=null;
 const get=vi.fn(async()=>({exists:!!data,get:(k:string)=>data?.[k]}));
 const tx={get} as unknown as Transaction;
 await expect(assertProductionEnabled(db,tx)).rejects.toThrow("AUTONOMOUS_PRODUCTION_DISABLED");
 expect(get).toHaveBeenCalledWith(PRODUCTION_GATE);
 data={kind:"cleanup-autonomous-production-v1",version:"a12",enabled:true,database:"default"};
 await expect(assertProductionEnabled(db,tx)).resolves.toBeUndefined();
 data.enabled=false;
 await expect(assertProductionEnabled(db,tx)).rejects.toThrow("AUTONOMOUS_PRODUCTION_DISABLED");
});
test("production browser accepts only bound real envelopes, never demo envelopes",()=>{
 const jobId="00000000-0000-4000-8000-000000000001",planDigest="a".repeat(64);
 const request={jobId,phase:"prepare",status:"succeeded",launchState:"bound",createdAtMs:1000,expiresAtMs:1201000,productionWriteAuthorized:true,result:{status:"awaiting_confirmation",planDigest,changedDocuments:1}};
 const job={jobId,action:"archive",planDigest,status:"awaiting_confirmation",createdAtMs:1000,expiresAtMs:601000};
 const binding={competitionId:"league-one",playerIds:["AbCd1234567890123456"],action:"archive",planDigest};
 const detail={demoOnly:false,productionWriteAuthorized:true,request,authoritative:{job,binding}};
 expect(parseDispatchDetail(detail,jobId,"prepare",true).authoritative?.binding.playerIds).toEqual(binding.playerIds);
 expect(()=>parseDispatchDetail(detail,jobId,"prepare")).toThrow();
 expect(()=>parseDispatchDetail({...detail,request:{...request,launchState:"reserved"}},jobId,"prepare",true)).toThrow();
 expect(()=>parseDispatchDetail({...detail,productionWriteAuthorized:false},jobId,"prepare",true)).toThrow();
});
