import {test,expect,vi} from "vitest";
import {initializeApp,deleteApp,getApps} from "firebase-admin/app";
import {getFirestore,type Firestore} from "firebase-admin/firestore";
import {getAuth,type Auth} from "firebase-admin/auth";
import {NextRequest} from "next/server";
import {randomUUID} from "node:crypto";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {DEMO_PROJECT,canApplyMergeInDemo} from "../src/services/player/playerMergeSafety";
import {FINAL_EPOCH_PATH} from "../src/server/player/PlayerCleanupMaintenance";
import {fixture,competition} from "./player-cleanup-e7-fixture";

const exec=promisify(execFile);
const mocked=vi.hoisted(()=>({db:undefined as Firestore|undefined,auth:undefined as Auth|undefined}));
vi.mock("server-only",()=>({}));
vi.mock("@/src/lib/firebaseAdmin",()=>({get adminDb(){return mocked.db;},get adminAuth(){return mocked.auth;}}));

test("authenticated asynchronous API, independent worker process, explicit confirmation, restore and reload",async()=>{
 if(!canApplyMergeInDemo(process.env,DEMO_PROJECT)||process.env.GCLOUD_PROJECT!==DEMO_PROJECT||
    process.env.GOOGLE_CLOUD_PROJECT!==DEMO_PROJECT||process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:8188"||
    process.env.FIREBASE_AUTH_EMULATOR_HOST!=="127.0.0.1:9198"||process.env.LUDI_CLEANUP_FINAL_DEMO!=="1"||
    process.env.LUDI_CLEANUP_AUTONOMOUS_DEMO!=="1"||process.env.VERCEL||process.env.LUDI_CLEANUP_FINAL_MODE||
    process.env.LUDI_CLEANUP_AUTONOMOUS_REHEARSAL||getApps().length)throw Error("A7D DEMO ONLY");
 const worker=process.env.LUDI_A7D_WORKER_JS;if(!worker)throw Error("A7D COMPILED WORKER REQUIRED");
 vi.stubEnv("FIREBASE_ADMIN_PROJECT_ID",DEMO_PROJECT);
 vi.stubEnv("LUDI_CLEANUP_AUTONOMOUS_API_DEMO","1");
 vi.stubEnv("LUDI_CLEANUP_ASYNC_API_DEMO","1");
 const app=initializeApp({projectId:DEMO_PROJECT},"cleanup-a7d");
 const db=getFirestore(app,"default"),auth=getAuth(app);mocked.db=db;mocked.auth=auth;
 try{
  expect(await db.listCollections()).toHaveLength(0);
  const x=fixture("a7d"),ids=[x.a,x.b];
  const seed=db.batch();for(const r of x.rows)seed.create(db.doc(r.path),r.data);
  seed.create(db.doc(FINAL_EPOCH_PATH),{kind:"cleanup-public-epoch-v1",epoch:1});await seed.commit();
  async function login(uid:string){
   const email=uid+"@example.invalid",password="SyntheticDemo-123!";
   await auth.createUser({uid,email,password});await db.doc("admins/"+uid).create({active:true});
   const r=await fetch("http://127.0.0.1:9198/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-a7d",
    {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email,password,returnSecureToken:true})});
   expect(r.ok).toBe(true);return (await r.json() as {idToken:string}).idToken;
  }
  const token=await login("a7d-alice"),other=await login("a7d-bob");
  const api=await import("../app/api/admin/player-cleanup-autonomous/route");
  async function call(query="",body?:object,bearer=token){
   const r=new NextRequest("http://localhost/api/admin/player-cleanup-autonomous"+query,
    {method:body?"POST":"GET",headers:{...(bearer?{Authorization:"Bearer "+bearer}:{}),...(body?{"Content-Type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{})});
   const response=body?await api.POST(r):await api.GET(r);
   return {status:response.status,data:await response.json()};
  }
  async function run(id:string,phase:"prepare"|"execute"){
   const {stdout}=await exec(process.execPath,[worker!,id,phase],{timeout:100000,env:{...process.env}});
   expect(stdout).toContain('"kind":"CLEANUP_DISPATCH_WORKER_DEMO"');
   expect(stdout).toContain('"productionWriteAuthorized":false');
  }
  const epoch=async()=> (await db.doc(FINAL_EPOCH_PATH).get()).get("epoch");
  const q=(id:string,phase:string)=>"?jobId="+id+"&phase="+phase;
  const id=randomUUID(), cmd={operation:"dispatchPrepare",jobId:id,action:"archive",competitionId:competition,playerIds:ids};
  expect((await call("",cmd,"")).status).toBe(401);
  expect((await call("",{...cmd,adminUid:"a7d-bob"})).status).toBe(400);
  expect((await call("",{...cmd,operation:"prepare"})).status).toBe(400);
  const queued=await call("",cmd);expect(queued.status).toBe(202);expect(queued.data.request.status).toBe("pending");
  expect((await call(q(id,"prepare"))).data.authoritative).toBeNull();
  expect((await call(q(id,"prepare"),undefined,other)).status).toBe(404);
  expect((await call("?view=requests")).data.requests).toHaveLength(1);
  expect((await call("?view=requests",undefined,other)).data.requests).toHaveLength(0);
  expect(await epoch()).toBe(1);
  await run(id,"prepare");
  const prepared=await call(q(id,"prepare"));expect(prepared.data.authoritative.job.status).toBe("awaiting_confirmation");
  const digest=prepared.data.authoritative.job.planDigest as string;
  expect(prepared.data.request.result.planDigest).toBe(digest);
  const execute={operation:"dispatchExecute",jobId:id,planDigest:digest};
  expect((await call("",execute)).status).toBe(409);
  expect((await call("",{operation:"confirm",jobId:id,planDigest:"0".repeat(64)})).status).toBe(409);
  expect((await call("",{operation:"confirm",jobId:id,planDigest:digest})).data.job.status).toBe("queued");
  expect((await call("",{operation:"execute",jobId:id})).status).toBe(400);
  expect((await call("",execute)).status).toBe(202);expect(await epoch()).toBe(1);
  for(const p of ids)expect((await db.doc("players/"+p).get()).exists).toBe(true);
  await run(id,"execute");await run(id,"execute");
  expect((await call(q(id,"execute"))).data.authoritative.job.status).toBe("committed");
  expect(await epoch()).toBe(2);
  for(const p of ids)expect((await db.doc("players/"+p).get()).exists).toBe(false);
  const rid=randomUUID();
  expect((await call("",{...cmd,jobId:rid,action:"restore"})).status).toBe(202);
  await run(rid,"prepare");
  const rd=(await call(q(rid,"prepare"))).data.authoritative.job.planDigest as string;
  expect((await call("",{operation:"confirm",jobId:rid,planDigest:rd})).status).toBe(200);
  expect((await call("",{operation:"dispatchExecute",jobId:rid,planDigest:rd})).status).toBe(202);
  await run(rid,"execute");expect(await epoch()).toBe(3);
  for(const row of x.rows)expect((await db.doc(row.path).get()).data()).toEqual(row.data);
  expect((await db.doc("playerMergeLocks/global").get()).exists).toBe(false);
  await expect(exec(process.execPath,[worker,id,"execute"],{timeout:10000,env:{...process.env,CLOUD_RUN_JOB:"not-demo"}})).rejects.toThrow("DISPATCH_WORKER_DEMO_ONLY");
  vi.stubEnv("VERCEL","1");expect((await call("?view=requests")).status).toBe(404);
  expect((await call("",cmd)).status).toBe(404);
 }finally{await db.terminate();await deleteApp(app);vi.unstubAllEnvs();}
},300000);
