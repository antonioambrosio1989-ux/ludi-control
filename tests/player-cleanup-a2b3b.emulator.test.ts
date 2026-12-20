import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { initializeApp, deleteApp, type App } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { NextRequest } from "next/server";
import { GET as list, POST as draft } from "../app/api/admin/fotogallery/route";
import { GET as manageRead, POST as cover } from "../app/api/admin/fotogallery/manage/route";
import { POST as upload } from "../app/api/admin/fotogallery/upload/route";
import { POST as publication } from "../app/api/admin/fotogallery/publication/route";
import { POST as deletion } from "../app/api/admin/fotogallery/deletion/route";
import { POST as maintenance } from "../app/api/admin/fotogallery/maintenance/control/route";
import { GET as cron } from "../app/api/cron/gallery-maintenance/route";
import { galleryAlbumId } from "../src/lib/gallery/model";
import { PLAYER_WRITE_MUTEX, PLAYER_WRITE_LEASES, assertExclusivePlayerWriteAvailable } from "../src/server/player/PlayerWriteCoordination";

let app: App;
let db: Firestore;
const mocks=vi.hoisted(()=>({send:vi.fn(),sign:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@/src/lib/firebaseAdmin",()=>({get adminDb(){return db;}}));
vi.mock("@/src/lib/requireAdminApi",()=>({requireAdminApi:async(request:Request)=>{
  if(request.headers.get("authorization")!=="Bearer demo-admin")throw Error("FORBIDDEN");
  return {uid:"demo-admin"};
}}));
// Real command objects, fake client. Never create a live R2 client or send a real request.
vi.mock("@aws-sdk/client-s3",async(importOriginal)=>{
  const actual=await importOriginal<typeof import("@aws-sdk/client-s3")>();
  return {...actual,S3Client:class {send= mocks.send;destroy(){} }};
});
vi.mock("@aws-sdk/s3-request-presigner",()=>({getSignedUrl:mocks.sign}));
const seasonId="demo-season",competitionId="league-one",matchId="demo-match",photoId="a".repeat(64);
const albumId=galleryAlbumId(seasonId,"regular",matchId);
const context={seasonId,competitionId,albumId};
const sizes={thumb:10,preview:10,hd:10};
function post(body:object,authorized=true){
  return new NextRequest("http://localhost/api/admin/fotogallery",{method:"POST",
    headers:{"Content-Type":"application/json",authorization:authorized?"Bearer demo-admin":"Bearer invalid"},body:JSON.stringify(body)});
}
function get(query="",token="demo-admin"){
  return new NextRequest("http://localhost/api/gallery?"+query,{headers:{authorization:"Bearer "+token}});
}
const album=()=>db.doc("galleryAlbums/"+albumId);
const mutex=()=>db.doc(PLAYER_WRITE_MUTEX);
const leases=()=>db.collection(PLAYER_WRITE_LEASES);
async function busy(response:Response){
  expect(response.status).toBe(503);
  expect((await response.json()).code).toBe("PLAYER_MERGE_BUSY");
  expect(response.headers.get("Retry-After")).toBe("30");
}
beforeAll(async()=>{
  if(process.env.GCLOUD_PROJECT!=="demo-ludi-player-merge-v3" ||
     process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:8188" ||
     process.env.FIREBASE_AUTH_EMULATOR_HOST!=="127.0.0.1:9198" ||
     process.env.NODE_ENV!=="test") throw Error("A2B3B DEMO ONLY");
  app=initializeApp({projectId:"demo-ludi-player-merge-v3"},"cleanup-a2b3b");
  db=getFirestore(app,"default");
  expect(await db.listCollections()).toHaveLength(0);
  for(const [key,value] of Object.entries({R2_PRIVATE_BUCKET:"fake-private",R2_PUBLIC_BUCKET:"fake-public",
    R2_ENDPOINT:"https://r2.invalid",R2_ACCESS_KEY_ID:"fake",R2_SECRET_ACCESS_KEY:"fake",
    R2_PUBLIC_BASE_URL:"https://gallery.invalid",VERCEL_ENV:"production",GALLERY_MAINTENANCE_ARMED:"true",CRON_SECRET:"demo-cron"}))
    vi.stubEnv(key,value);
  mocks.sign.mockResolvedValue("https://r2.invalid/fake");
  mocks.send.mockImplementation(async(command:{constructor:{name:string};input:{Key?:string}})=>{
    switch(command.constructor.name) {
      case "HeadObjectCommand":return {ContentLength:10,ContentType:command.input.Key?.endsWith(".jpg")?"image/jpeg":"image/webp"};
      case "CopyObjectCommand":return {};
      case "DeleteObjectCommand":return {};
      case "ListObjectsV2Command":return {Contents:[],IsTruncated:false};
      default:throw Error("UNEXPECTED_FAKE_COMMAND");
    }
  });
  const b=db.batch();
  b.create(db.doc("seasons/"+seasonId),{competitionId,status:"active",isCurrent:true,startYear:2027});
  b.create(db.doc("teams/home"),{name:"Home",shortName:"HOM"});
  b.create(db.doc("teams/away"),{name:"Away",shortName:"AWA"});
  b.create(db.doc("matches/"+matchId),{seasonId,published:true,status:"played",homeTeamId:"home",awayTeamId:"away"});
  b.create(db.doc("galleryMaintenanceConfig/global"),{enabled:true});
  await b.commit();
});
afterAll(async()=>{vi.unstubAllEnvs();if(db)await db.terminate();if(app)await deleteApp(app);});

test("locked gallery writes reject before any external operation; read remains available",async()=>{
  await mutex().create({token:"demo"});
  try {
    expect((await draft(post({...context,matchId,phase:"regular"},false))).status).toBe(403);
    expect((await cron(get("","bad-token"))).status).toBe(401);
    for(const action of [
      ()=>draft(post({...context,matchId,phase:"regular"})),
      ()=>cover(post({...context,photoId})),
      ...["prepare","finish"].map(action=>()=>upload(post({...context,photoId,action,sizes}))),
      ...["publish","withdraw","step"].map(action=>()=>publication(post({...context,action}))),
      ...["photos","album","step"].map(action=>()=>deletion(post({...context,action,photoIds:[photoId]}))),
      ...["enable","disable","run"].map(action=>()=>maintenance(post({action,confirm:true}))),
      ()=>cron(get("","demo-cron"))
    ]) await busy(await action());
    expect((await album().get()).exists).toBe(false);
    expect((await db.doc("galleryMaintenanceConfig/global").get()).get("enabled")).toBe(true);
    expect((await leases().get()).empty).toBe(true);
    expect(mocks.send).not.toHaveBeenCalled();expect(mocks.sign).not.toHaveBeenCalled();
    const response=await list(get("seasonId="+seasonId+"&competitionId="+competitionId));
    expect(response.status).toBe(200);
    expect((await response.json()).matches).toHaveLength(1);
  } finally {await mutex().delete();}
});

test("after unlock draft, direct upload reservation, finish and cover work with fake R2",async()=>{
  expect((await draft(post({...context,matchId,phase:"regular"}))).status).toBe(200);
  expect((await upload(post({...context,photoId,action:"prepare",sizes}))).status).toBe(200);
  expect((await album().get()).get("uploadUntil")).toBeGreaterThan(Date.now());
  expect(mocks.sign).toHaveBeenCalledTimes(3);
  expect((await upload(post({...context,photoId,action:"finish"}))).status).toBe(200);
  expect((await album().get()).get("photoCount")).toBe(1);
  expect((await album().get()).get("storageBytes")).toBe(30);
  expect((await cover(post({...context,photoId}))).status).toBe(200);
  expect((await album().get()).get("coverPhotoId")).toBe(photoId);
  await mutex().create({token:"demo"});
  try {
    const response=await manageRead(get("seasonId="+seasonId+"&competitionId="+competitionId+"&albumId="+albumId));
    expect(response.status).toBe(200);expect((await response.json()).photos).toHaveLength(1);
  } finally {await mutex().delete();}
  expect((await leases().get()).empty).toBe(true);
});

test("publication cannot overlap exclusive archive, even during R2 copy; retry after release",async()=>{
  expect((await publication(post({...context,action:"publish"}))).status).toBe(200);
  let entered!:()=>void,resume!:()=>void;
  const waiting=new Promise<void>(r=>{entered=r;});
  const pause=new Promise<void>(r=>{resume=r;});
  // First copy fails, second is pending: allSettled must retain the lease until both return.
  mocks.send.mockImplementationOnce(async()=>{throw Error("synthetic copy failure");})
    .mockImplementationOnce(async()=>{entered();await pause;return {};});
  const running=publication(post({...context,action:"step"}));
  try {
    await Promise.race([waiting,running.then(()=>{throw Error("copy did not pause");})]);
    expect((await leases().get()).size).toBeGreaterThan(0);
    await expect(db.runTransaction(async tx=>{
      await assertExclusivePlayerWriteAvailable(db,tx);tx.create(mutex(),{token:"not-allowed"});
    })).rejects.toThrow("Automatismi in corso");
    expect((await mutex().get()).exists).toBe(false);
  } finally {resume();}
  expect((await running).status).toBe(500);
  expect((await album().get()).get("status")).toBe("publishing");
  expect((await album().get()).get("publicationJob.processed")).toBe(0);
  expect((await leases().get()).empty).toBe(true);
  await mutex().create({token:"demo"});
  try {await busy(await publication(post({...context,action:"step"})));} finally {await mutex().delete();}
  expect((await publication(post({...context,action:"step"}))).status).toBe(200);
  expect((await album().get()).get("status")).toBe("published");
  expect((await album().get()).get("photoCount")).toBe(1);
  expect((await leases().get()).empty).toBe(true);
});

test("withdraw and manual deletion resume as before, with no external service",async()=>{
  expect((await publication(post({...context,action:"withdraw"}))).status).toBe(200);
  expect((await publication(post({...context,action:"step"}))).status).toBe(200);
  expect((await album().get()).get("status")).toBe("draft");
  // Existing signed-upload expiry is honored before manual deletion.
  expect((await deletion(post({...context,action:"photos",photoIds:[photoId]}))).status).toBe(409);
  await album().update({uploadUntil:0});
  expect((await deletion(post({...context,action:"photos",photoIds:[photoId]}))).status).toBe(200);
  expect((await deletion(post({...context,action:"step"}))).status).toBe(200);
  expect((await album().get()).get("status")).toBe("draft");
  expect((await album().get()).get("photoCount")).toBe(0);
  expect((await leases().get()).empty).toBe(true);
});

test("automatic expired-album maintenance can run but pauses under player mutex",async()=>{
  const retired=db.doc("galleryAlbums/old-album");
  await db.doc("seasons/old-season").create({competitionId,status:"completed",isCurrent:false,startYear:2026});
  await retired.create({seasonId:"old-season",competitionId,status:"draft",photoCount:0});
  await mutex().create({token:"demo"});
  try{
    await busy(await cron(get("","demo-cron")));
    expect((await retired.get()).get("status")).toBe("draft");
  } finally{await mutex().delete();}
  expect((await cron(get("","demo-cron"))).status).toBe(200);
  expect((await retired.get()).exists).toBe(false);
  expect((await db.doc("galleryMaintenanceTombstones/old-album").get()).exists).toBe(true);
  expect((await album().get()).exists).toBe(true);
  expect((await leases().get()).empty).toBe(true);
  expect((await maintenance(post({action:"disable"}))).status).toBe(200);
  expect((await db.doc("galleryMaintenanceConfig/global").get()).get("enabled")).toBe(false);
});
