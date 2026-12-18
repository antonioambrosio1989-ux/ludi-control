import {test,expect} from "vitest";
import {initializeApp,deleteApp} from "firebase-admin/app";
import {getFirestore} from "firebase-admin/firestore";
import {writeFileSync} from "node:fs";
import {DEMO_PROJECT,canApplyMergeInDemo} from "../src/services/player/playerMergeSafety";
import {archivePlayerBatchInDemo,restorePlayerBatchInDemo,CLEANUP_DEMO_EPOCH_PATH} from "../src/server/player/PlayerCleanupBatchDemo";
import {fixture,competition} from "./player-cleanup-e7-fixture";

test("export only actual E18 archive and restore snapshots for final public integration",async()=>{
 if(process.env.LUDI_E19_ISOLATED!=="1"||process.env.GCLOUD_PROJECT!==DEMO_PROJECT||
 !canApplyMergeInDemo(process.env,DEMO_PROJECT)||process.env.LUDI_PLAYER_CLEANUP_E4_DEMO!=="true"||
 process.env.LUDI_PLAYER_CLEANUP_E7_DEMO!=="true"||process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:8188"||
 process.env.FIREBASE_AUTH_EMULATOR_HOST!=="127.0.0.1:9198"||!process.env.LUDI_E18_FIXTURE)throw Error("E19 DEMO ONLY");
 const app=initializeApp({projectId:DEMO_PROJECT},"cleanup-e19-control"),db=getFirestore(app,"default");
 try{
  expect(Reflect.get(db,"projectId")).toBe(DEMO_PROJECT);expect(await db.listCollections()).toHaveLength(0);
  const x=fixture("e18-public");
  Object.assign(x.rows.find(r=>r.path===x.matchPath)!.data,{published:true,matchweek:1,date:"2026-10-01",time:"21:30",matchType:"regularSeason"});
  const marker=db.doc(CLEANUP_DEMO_EPOCH_PATH),batch=db.batch();
  batch.create(marker,{kind:"cleanup-e18-demo-epoch-v1",epoch:1,transition:"restore",syntheticCleanupFixture:true});
  for(const r of x.rows)batch.create(db.doc(r.path),r.data);
  await batch.commit();
  const row=async()=>Promise.all(x.rows.map(async r=>({path:r.path,data:(await db.doc(r.path).get()).data()??null})));
  const initial=await row(),initialEpoch=(await marker.get()).data();
  await archivePlayerBatchInDemo(db,competition,[x.a,x.b]);
  const archived=await row(),archiveEpoch=(await marker.get()).data();
  expect(archiveEpoch?.epoch).toBe(2);
  await restorePlayerBatchInDemo(db,[x.a,x.b]);
  const restored=await row(),restoreEpoch=(await marker.get()).data();
  expect(restoreEpoch?.epoch).toBe(3);expect(restored).toEqual(initial);
  writeFileSync(process.env.LUDI_E18_FIXTURE!,JSON.stringify({kind:"e18-synthetic-v1",seasonId:x.sid,playerIds:[x.a,x.b],reportPath:x.reportPath,
    initial,archived,restored,initialEpoch,archiveEpoch,restoreEpoch}),"utf8");
 }finally{await db.terminate();await deleteApp(app);}
},120000);
