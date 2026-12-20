import { beforeAll, afterAll, test, expect, vi } from "vitest";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { deleteApp, getApps } from "firebase-admin/app";
import type { Firestore } from "firebase-admin/firestore";
import { DEMO_PROJECT } from "../src/services/player/playerMergeSafety";
import { AUTONOMOUS_JOBS, claimBoundJob, beginMutation, getStoredJob } from "../src/server/player/PlayerCleanupAutonomousJobs";
import { FINAL_EPOCH_PATH } from "../src/server/player/PlayerCleanupMaintenance";
import { PLAYER_WRITE_MUTEX } from "../src/server/player/PlayerWriteCoordination";
import { fixture, competition } from "./player-cleanup-e7-fixture";

vi.mock("server-only",()=>({}));
let db:Firestore;
let route:typeof import("../app/api/admin/player-cleanup-autonomous/route");
type Identity={idToken:string;localId:string};
let alice:Identity,bob:Identity,ordinary:Identity;
const base="http://localhost/api/admin/player-cleanup-autonomous";
async function signup(label:string):Promise<Identity>{
  const r=await fetch("http://127.0.0.1:9198/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-key",{
    method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({email:label+"@example.invalid",password:"Synthetic-only-123!",returnSecureToken:true})
  });
  if(!r.ok)throw Error("AUTH_EMULATOR_SIGNUP_FAILED");
  return await r.json() as Identity;
}
async function result(r:Response){
  expect(r.headers.get("cache-control")).toBe("private, no-store");
  const data=await r.json();
  expect(data.demoOnly).toBe(true);expect(data.productionWriteAuthorized).toBe(false);
  expect(JSON.stringify(data)).not.toMatch(/"(workerToken|recoveryWitness|selectionPayload)"/);
  return {status:r.status,data};
}
function get(query="",token?:string){
  return route.GET(new NextRequest(base+query,{headers:token?{Authorization:"Bearer "+token}:{}})).then(result);
}
function post(payload:unknown,token?:string,contentType="application/json"){
  return route.POST(new NextRequest(base,{method:"POST",headers:{"Content-Type":contentType,...(token?{Authorization:"Bearer "+token}:{})},body:JSON.stringify(payload)})).then(result);
}
const epoch=async()=> (await db.doc(FINAL_EPOCH_PATH).get()).get("epoch");
const locked=async()=> (await db.doc(PLAYER_WRITE_MUTEX).get()).exists;
async function seed(tag:string){
  const x=fixture(tag),batch=db.batch();
  for(const row of x.rows)batch.create(db.doc(row.path),row.data);
  await batch.commit();
  return x;
}
beforeAll(async()=>{
  if(process.env.NODE_ENV!=="test"||process.env.GCLOUD_PROJECT!==DEMO_PROJECT||
    process.env.GOOGLE_CLOUD_PROJECT!==DEMO_PROJECT||process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:8188"||
    process.env.FIREBASE_AUTH_EMULATOR_HOST!=="127.0.0.1:9198"||process.env.LUDI_CLEANUP_AUTONOMOUS_DEMO!=="1"||
    process.env.LUDI_CLEANUP_FINAL_DEMO!=="1"||process.env.LUDI_PLAYER_MERGE_ENABLED!=="true"||
    process.env.LUDI_PLAYER_MERGE_V3_DEMO!=="true"||process.env.VERCEL||process.env.LUDI_CLEANUP_FINAL_MODE||getApps().length)
      throw Error("A4A DEMO ONLY");
  vi.stubEnv("FIREBASE_ADMIN_PROJECT_ID",DEMO_PROJECT);
  vi.stubEnv("FIREBASE_ADMIN_CLIENT_EMAIL","synthetic@"+DEMO_PROJECT+".iam.gserviceaccount.com");
  vi.stubEnv("FIREBASE_ADMIN_PRIVATE_KEY",generateKeyPairSync("rsa",{modulusLength:2048,
    privateKeyEncoding:{type:"pkcs8",format:"pem"},publicKeyEncoding:{type:"spki",format:"pem"}}).privateKey);
  vi.stubEnv("LUDI_CLEANUP_AUTONOMOUS_API_DEMO","1");
  route=await import("../app/api/admin/player-cleanup-autonomous/route");
  // Disabled even with a production project configured; no SDK initialization.
  vi.stubEnv("FIREBASE_ADMIN_PROJECT_ID","ludi-os");
  expect((await get()).status).toBe(404);
  expect((await post({})).status).toBe(404);
  expect(getApps()).toHaveLength(0);
  vi.stubEnv("FIREBASE_ADMIN_PROJECT_ID",DEMO_PROJECT);
  db=(await import("../src/lib/firebaseAdmin")).adminDb;
  expect(Reflect.get(db,"projectId")).toBe(DEMO_PROJECT);
  expect(await db.listCollections()).toHaveLength(0);
  alice=await signup("cleanup-admin-a4a");bob=await signup("cleanup-other-a4a");ordinary=await signup("cleanup-user-a4a");
  await db.doc("admins/"+alice.localId).create({active:true});
  await db.doc("admins/"+bob.localId).create({active:true});
  await db.doc(FINAL_EPOCH_PATH).create({kind:"cleanup-public-epoch-v1",epoch:1});
});
afterAll(async()=>{
  if(db)await db.terminate();
  await Promise.all(getApps().map(app=>deleteApp(app)));
  vi.unstubAllEnvs();
});
test("disabled, unauthenticated, forged owner, malformed payload and ordinary users cannot write",async()=>{
  const uid=alice.idToken;
  vi.stubEnv("LUDI_CLEANUP_AUTONOMOUS_API_DEMO","0");
  expect((await get("",uid)).status).toBe(404);
  expect((await post({operation:"execute",jobId:randomUUID()},uid)).status).toBe(404);
  vi.stubEnv("LUDI_CLEANUP_AUTONOMOUS_API_DEMO","1");
  expect((await get()).status).toBe(401);
  expect((await get("","invalid-token")).status).toBe(401);
  expect((await get("",ordinary.idToken)).status).toBe(403);
  expect((await post({operation:"execute",jobId:randomUUID()},ordinary.idToken)).status).toBe(403);
  expect((await get("?jobId=invalid",uid)).status).toBe(400);
  expect((await get("?jobId="+randomUUID()+"&jobId="+randomUUID(),uid)).status).toBe(400);
  const x=await seed("a4a");
  const jobId=randomUUID();
  const prepare={operation:"prepare",jobId,action:"archive",competitionId:competition,playerIds:[x.a,x.b]};
  expect((await post({...prepare,adminUid:bob.localId},uid)).status).toBe(400);
  expect((await post({...prepare,planDigest:"a".repeat(64)},uid)).status).toBe(400);
  expect((await post({...prepare,playerIds:[x.a,x.a]},uid)).status).toBe(400);
  expect((await post(prepare,uid,"text/plain")).status).toBe(400);
  expect((await post({...prepare,padding:"a".repeat(9000)},uid)).status).toBe(400);
  expect((await db.collection(AUTONOMOUS_JOBS).get()).size).toBe(0);
  expect(await epoch()).toBe(1);expect(await locked()).toBe(false);
});
test("real Auth + Firestore handlers prepare, confirm, execute, reload and restore exact batch",async()=>{
  const x=await seed("a4a-flow"),ids=[x.a,x.b],jobId=randomUUID(),uid=alice.idToken;
  const prepare=await post({operation:"prepare",jobId,action:"archive",competitionId:competition,playerIds:ids},uid);
  expect(prepare.status).toBe(200);
  expect(prepare.data.job.status).toBe("awaiting_confirmation");
  expect(prepare.data.job.adminUid).toBe(alice.localId);
  const d=prepare.data.plan.digest;
  expect((await get("?jobId="+jobId,uid)).data.binding.playerIds).toEqual(ids.sort());
  expect((await get("",bob.idToken)).data.jobs).toEqual([]);
  expect((await get("?jobId="+jobId,bob.idToken)).status).toBe(404);
  expect((await get("?jobId="+randomUUID(),bob.idToken)).status).toBe(404);
  expect((await post({operation:"execute",jobId},bob.idToken)).status).toBe(404);
  expect((await post({operation:"execute",jobId},uid)).status).toBe(409);
  expect((await post({operation:"confirm",jobId,planDigest:"f".repeat(64)},uid)).status).toBe(409);
  expect((await post({operation:"confirm",jobId,planDigest:d},uid)).data.job.status).toBe("queued");
  await db.doc("admins/"+alice.localId).update({active:false});
  expect((await post({operation:"execute",jobId},uid)).status).toBe(403);
  await db.doc("admins/"+alice.localId).update({active:true});
  const done=await post({operation:"execute",jobId},uid);
  expect(done.status).toBe(200);expect(done.data.job.status).toBe("committed");
  expect(await epoch()).toBe(2);expect(await locked()).toBe(false);
  for(const player of ids)expect((await db.doc("players/"+player).get()).exists).toBe(false);
  expect((await post({operation:"execute",jobId},uid)).data.job).toEqual(done.data.job);
  expect(await epoch()).toBe(2);
  const restoreId=randomUUID();
  const prepared=await post({operation:"prepare",jobId:restoreId,action:"restore",competitionId:competition,playerIds:ids},uid);
  expect(prepared.status).toBe(200);
  expect((await post({operation:"confirm",jobId:restoreId,planDigest:prepared.data.plan.digest},uid)).status).toBe(200);
  expect((await post({operation:"execute",jobId:restoreId},uid)).data.job.status).toBe("committed");
  expect(await epoch()).toBe(3);expect(await locked()).toBe(false);
  for(const row of x.rows)expect((await db.doc(row.path).get()).data()).toEqual(row.data);
});
test("cancel and explicit recovery preserve data and fence an interrupted job",async()=>{
  const x=await seed("a4a-recover"),uid=alice.idToken;
  const jobId=randomUUID(),prepare={operation:"prepare",jobId,action:"archive",competitionId:competition,playerIds:[x.a,x.b]};
  expect((await post(prepare,uid)).status).toBe(200);
  expect((await post({operation:"cancel",jobId},uid)).data.job.status).toBe("cancelled");
  expect((await post({operation:"execute",jobId},uid)).status).toBe(409);
  const second=randomUUID(),p=await post({...prepare,jobId:second},uid);
  expect(p.status).toBe(200);
  const d=p.data.plan.digest;
  expect((await post({operation:"confirm",jobId:second,planDigest:d},uid)).status).toBe(200);
  const {binding}=await getStoredJob(db,alice.localId,second);
  const {token}=await claimBoundJob(db,alice.localId,second,binding);
  await beginMutation(db,second,token);
  expect((await post({operation:"recover",jobId:second,planDigest:d},bob.idToken)).status).toBe(404);
  expect((await post({operation:"recover",jobId:second,planDigest:"b".repeat(64)},uid)).status).toBe(409);
  expect(await locked()).toBe(true);
  expect((await post({operation:"recover",jobId:second,planDigest:d},uid)).data.job.status).toBe("recovered_without_commit");
  expect(await locked()).toBe(false);expect(await epoch()).toBe(3);
  expect((await post({operation:"execute",jobId:second},uid)).status).toBe(409);
  for(const row of x.rows)expect((await db.doc(row.path).get()).data()).toEqual(row.data);
});
