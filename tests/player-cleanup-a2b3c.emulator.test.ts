import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { initializeApp, deleteApp, type App } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { createHash } from "node:crypto";
import { POST as register, DELETE as unregister } from "../app/api/notifications/subscriptions/route";
import { POST as pushTest } from "../app/api/notifications/test/route";
import { PushNotificationSender } from "../src/server/notifications/PushNotificationSender";
import { PLAYER_WRITE_MUTEX, PLAYER_WRITE_LEASES, assertExclusivePlayerWriteAvailable } from "../src/server/player/PlayerWriteCoordination";
import { POST as friends } from "../app/api/games/friends/route";
import { mutateFriendGroup } from "../src/server/games/social/GamesFriendsServer";
import { enqueueUploadedFileForCleanup } from "../src/lib/uploadThingCleanupQueue";
import { requireUploadThingAdmin } from "../src/lib/requireUploadThingAdmin";
let app:App;
let db:Firestore;
const mocks=vi.hoisted(()=>({send:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@/src/lib/firebaseAdmin",()=>({get adminDb(){return db;},
  adminAuth:{verifyIdToken:async(token:string)=>{
    if(!["alice","bob"].includes(token))throw Error("INVALID_TOKEN");
    return {uid:token,email:token+"@example.invalid"};
  }},
  adminMessaging:{sendEachForMulticast:mocks.send}
}));
vi.mock("@/src/lib/requireGamesApiAccess",()=>({requireGamesApiAccess:async()=>({ok:true,decodedToken:{uid:"alice"}})}));
vi.mock("@/src/server/games/profile/GamesProfileServer",()=>({getGamesSeasonScores:async()=>[]}));
vi.mock("@/src/server/games/GamesEntitlementServer",()=>({resolveCurrentGamesSeasonId:async()=>"demo-season"}));
function request(uid:string,body:object,method="POST"){
  return new Request("http://localhost/api/demo",{method,headers:{
    "Content-Type":"application/json",authorization:"Bearer "+uid
  },body:JSON.stringify(body)});
}
const fid="demo-device";
const device=()=>db.doc("pushInstallations/"+createHash("sha256").update(fid).digest("hex"));
const lock=()=>db.doc(PLAYER_WRITE_MUTEX);
const leases=()=>db.collection(PLAYER_WRITE_LEASES);
async function busy(r:Response){
  expect(r.status).toBe(503);expect((await r.json()).code).toBe("PLAYER_MERGE_BUSY");
  expect(r.headers.get("Retry-After")).toBe("30");
}
beforeAll(async()=>{
  if(process.env.GCLOUD_PROJECT!=="demo-ludi-player-merge-v3" ||
     process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:8188" ||
     process.env.FIREBASE_AUTH_EMULATOR_HOST!=="127.0.0.1:9198" ||
     process.env.NODE_ENV!=="test") throw Error("A2B3C DEMO ONLY");
  app=initializeApp({projectId:"demo-ludi-player-merge-v3"},"cleanup-a2b3c");
  db=getFirestore(app,"default");
  expect(await db.listCollections()).toHaveLength(0);
  await db.doc("admins/alice").create({active:true});
  await db.doc("users/alice/settings/preferences").create({notificationsEnabled:true});
  mocks.send.mockResolvedValue({successCount:1,failureCount:0,responses:[{success:true}]});
});
afterAll(async()=>{if(db)await db.terminate();if(app)await deleteApp(app);});
test("push subscriptions and test send are blocked, authentication unchanged",async()=>{
  expect((await register(request("alice",{fid}))).status).toBe(200);
  const old=await device().get();
  await lock().create({token:"demo"});
  try {
    expect((await register(request("invalid",{fid}))).status).toBe(401);
    await busy(await register(request("bob",{fid})));
    await busy(await unregister(request("alice",{fid},"DELETE")));
    await busy(await pushTest(request("alice",{fid})));
    await expect(PushNotificationSender.sendToCategory({category:"calendar",title:"demo",body:"demo"})).rejects.toThrow("PLAYER_MERGE_BUSY");
    expect((await device().get()).updateTime?.isEqual(old.updateTime!)).toBe(true);
    expect(mocks.send).not.toHaveBeenCalled();expect((await leases().get()).empty).toBe(true);
  } finally {await lock().delete();}
  expect((await register(request("bob",{fid}))).status).toBe(200);
  expect((await device().get()).get("uid")).toBe("bob");
  expect((await unregister(request("alice",{fid},"DELETE"))).status).toBe(200);
  expect((await device().get()).get("uid")).toBe("bob");
  expect((await unregister(request("bob",{fid},"DELETE"))).status).toBe(200);
  expect((await device().get()).exists).toBe(false);
  expect((await register(request("alice",{fid}))).status).toBe(200);
});
test("web FCM send holds the lease through stale cleanup and releases on completion",async()=>{
  let entered!:()=>void,resume!:()=>void;
  const waiting=new Promise<void>(r=>{entered=r;});
  const pause=new Promise<void>(r=>{resume=r;});
  mocks.send.mockImplementationOnce(async()=>{
    entered();await pause;
    return {successCount:0,failureCount:1,responses:[{success:false,error:{code:"messaging/registration-token-not-registered"}}]};
  });
  const running=pushTest(request("alice",{fid}));
  try {
    await Promise.race([waiting,running.then(()=>{throw Error("FCM did not pause");})]);
    expect((await leases().get()).size).toBeGreaterThan(0);
    await expect(db.runTransaction(async tx=>{
      await assertExclusivePlayerWriteAvailable(db,tx);tx.create(lock(),{token:"not-allowed"});
    })).rejects.toThrow("Automatismi in corso");
    expect((await lock().get()).exists).toBe(false);
    expect((await device().get()).exists).toBe(true);
  } finally {resume();}
  expect((await running).status).toBe(502);
  expect((await device().get()).exists).toBe(false);
  expect((await leases().get()).empty).toBe(true);
  expect((await register(request("alice",{fid}))).status).toBe(200);
  expect((await pushTest(request("alice",{fid}))).status).toBe(200);
  expect((await leases().get()).empty).toBe(true);
  mocks.send.mockRejectedValueOnce(Error("synthetic FCM failure"));
  expect((await pushTest(request("alice",{fid}))).status).toBe(500);
  expect((await leases().get()).empty).toBe(true);
});

test("Games friend group lifecycle and upload queue guarded, uploads not admitted during maintenance",async()=>{
  const uid="alice",season="demo-season";
  const created=await friends(request(uid,{action:"create",name:"Demo gruppo"}));
  expect(created.status).toBe(200);
  const {id}=await created.json();
  const group=db.doc("gamesFriendGroups/"+id);
  const old=await group.get();
  const candidate={key:"fake-media-key",url:"https://media.invalid/demo",source:"player-photo",uploadedBy:uid};
  const queue=db.doc("uploadThingCleanupQueue/"+createHash("sha256").update(candidate.key).digest("hex"));
  await lock().create({token:"demo"});
  try{
    await busy(await friends(request(uid,{action:"create",name:"Secondo gruppo"})));
    await busy(await friends(request(uid,{action:"leave",id})));
    await expect(mutateFriendGroup({uid:"bob",season,action:"join",id})).rejects.toThrow("PLAYER_MERGE_BUSY");
    expect((await group.get()).updateTime?.isEqual(old.updateTime!)).toBe(true);
    await expect(requireUploadThingAdmin(request(uid,{}))).rejects.toThrow("Manutenzione giocatori");
    await expect(enqueueUploadedFileForCleanup(candidate)).rejects.toThrow("PLAYER_MERGE_BUSY");
    expect((await queue.get()).exists).toBe(false);
  }finally{await lock().delete();}
  expect((await requireUploadThingAdmin(request(uid,{}))).uid).toBe(uid);
  await enqueueUploadedFileForCleanup(candidate);
  const q=await queue.get();expect(q.get("reason")).toBe("upload-unclaimed");
  expect(q.get("notBeforeAt").toMillis()).toBeGreaterThan(Date.now()+23*3600000);
  await mutateFriendGroup({uid:"bob",season,action:"join",id});
  expect(Object.keys((await group.get()).get("members"))).toHaveLength(2);
  expect((await friends(request(uid,{action:"leave",id}))).status).toBe(200);
  expect((await group.get()).get("ownerId")).toBe("bob");
  await mutateFriendGroup({uid:"bob",season,action:"leave",id});
  expect((await group.get()).exists).toBe(false);
  expect((await leases().get()).empty).toBe(true);
});
