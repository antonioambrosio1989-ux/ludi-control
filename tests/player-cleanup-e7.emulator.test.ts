import { beforeAll, afterAll, test, expect } from "vitest";
import { initializeApp, deleteApp, type App } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { DEMO_PROJECT, canApplyMergeInDemo } from "../src/services/player/playerMergeSafety";
import { archivePlayerBatchInDemo, restorePlayerBatchInDemo } from "../src/server/player/PlayerCleanupBatchDemo";
import { restorePlayerInDemo } from "../src/server/player/PlayerCleanupArchiveDemo";
import { parseTemporaryLineupGuestId } from "../src/services/match/TemporaryMatchPlayer";
import { fixture, competition } from "./player-cleanup-e7-fixture";

let app:App,db:Firestore;
beforeAll(async()=>{
  if(process.env.GCLOUD_PROJECT!==DEMO_PROJECT||!canApplyMergeInDemo(process.env,DEMO_PROJECT)||
    process.env.LUDI_PLAYER_CLEANUP_E4_DEMO!=="true"||process.env.LUDI_PLAYER_CLEANUP_E7_DEMO!=="true"||
    !/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST??""))throw Error("E7 EMULATORE DEMO OBBLIGATORIO");
  app=initializeApp({projectId:DEMO_PROJECT},"cleanup-e7-demo");
  db=getFirestore(app,"default");
  expect(Reflect.get(db,"projectId")).toBe(DEMO_PROJECT);
  expect(await db.listCollections()).toHaveLength(0);
},120000);
afterAll(async()=>{if(db)await db.terminate();if(app)await deleteApp(app);});
async function seed(tag:string){
  const x=fixture(tag),batch=db.batch();
  for(const r of x.rows)batch.create(db.doc(r.path),r.data);
  await batch.commit();return x;
}
async function intact(x:ReturnType<typeof fixture>){
  for(const r of x.rows)expect((await db.doc(r.path).get()).data()).toEqual(r.data);
  expect((await db.doc("playerMergeLocks/global").get()).exists).toBe(false);
}
test("salvataggio e ripristino atomici per due giocatori nello stesso tabellino",async()=>{
  const x=await seed("roundtrip");
  const r=await archivePlayerBatchInDemo(db,competition,[x.b,x.a]);
  expect(r).toMatchObject({demoOnly:true,playerIds:[x.a,x.b],changedDocuments:10});
  for(const id of [x.a,x.b])expect((await db.doc("players/"+id).get()).exists).toBe(false);
  const a=(await db.doc(x.reportPath).get()).data()!,before=x.rows.find(row=>row.path===x.reportPath)!.data;
  const [ta,tb]=a.data.homePresentPlayerIds;
  expect(parseTemporaryLineupGuestId(ta)?.name).toBe("Mario Rossi");
  expect(parseTemporaryLineupGuestId(tb)?.name).toBe("Luca Verdi");
  expect(JSON.parse(JSON.stringify(a).replaceAll(ta,x.a).replaceAll(tb,x.b))).toEqual(before);
  expect((await db.doc(x.reportPath+"/versions/1").get()).get("data")).toEqual(a.data);
  const backups=await db.doc(r.auditPath).collection("backups").get();
  expect(backups.size).toBe(10);expect(new Set(backups.docs.map(d=>d.get("path"))).size).toBe(10);
  expect((await db.doc(x.matchPath).get()).data()).toEqual(x.rows.find(d=>d.path===x.matchPath)!.data);
  await expect(restorePlayerBatchInDemo(db,[x.a])).rejects.toThrow("E7_RESTORE_CONFLICT");
  await expect(restorePlayerInDemo(db,x.a)).rejects.toThrow("E4_RESTORE_CONFLICT");
  expect((await db.doc("players/"+x.a).get()).exists).toBe(false);
  await restorePlayerBatchInDemo(db,[x.b,x.a]);
  await intact(x);
  for(const id of [x.a,x.b])expect((await db.doc("playerMergeTombstones/"+id).get()).exists).toBe(false);
  expect((await db.doc(r.auditPath).get()).get("status")).toBe("restored");
},120000);
test("un giocatore protetto blocca anche l'altro; nessun backup o tomba",async()=>{
  const x=await seed("blocked");
  await db.doc("hallOfFame/e7-blocked").create({playerId:x.b,syntheticCleanupFixture:true});
  const auditCount=(await db.collection("playerCleanupE7DemoAudits").get()).size;
  await expect(archivePlayerBatchInDemo(db,competition,[x.a,x.b])).rejects.toThrow("E4_NOT_ELIGIBLE");
  await intact(x);
  expect((await db.collection("playerCleanupE7DemoAudits").get()).size).toBe(auditCount);
  for(const id of [x.a,x.b])expect((await db.doc("playerMergeTombstones/"+id).get()).exists).toBe(false);
},120000);
test("modifica successiva a un tabellino impedisce ogni ripristino parziale",async()=>{
  const x=await seed("changed"),r=await archivePlayerBatchInDemo(db,competition,[x.a,x.b]);
  await db.doc(x.reportPath).update({note:"modifica successiva"});
  await expect(restorePlayerBatchInDemo(db,[x.a,x.b])).rejects.toThrow("E7_RESTORE_CONFLICT");
  for(const id of [x.a,x.b])expect((await db.doc("players/"+id).get()).exists).toBe(false);
  expect((await db.doc(r.auditPath).get()).get("status")).toBe("completed");
  expect((await db.doc(x.reportPath).get()).get("note")).toBe("modifica successiva");
},120000);
test("riferimento nuovo a un ID temporaneo blocca tutto il ripristino",async()=>{
  const x=await seed("newref"),r=await archivePlayerBatchInDemo(db,competition,[x.a,x.b]);
  const temp=(await db.doc(x.reportPath).get()).get("data.homePresentPlayerIds")[0];
  await db.doc("unknownE7/root/nested/ref").create({playerId:temp});
  await expect(restorePlayerBatchInDemo(db,[x.a,x.b])).rejects.toThrow("E7_RESTORE_NEW_REFERENCE");
  for(const id of [x.a,x.b])expect((await db.doc("players/"+id).get()).exists).toBe(false);
  expect((await db.doc(r.auditPath).get()).get("status")).toBe("completed");
},120000);
test("nessuna operazione fuori dal perimetro sintetico",async()=>{
  const x=await seed("nonsynthetic");
  await db.doc("players/"+x.b).update({syntheticCleanupFixture:false});
  await expect(archivePlayerBatchInDemo(db,competition,[x.a,x.b])).rejects.toThrow("E7_NON_SYNTHETIC_DOCUMENT");
  expect((await db.doc("players/"+x.a).get()).exists).toBe(true);
  await expect(archivePlayerBatchInDemo(db,competition,[x.a,"real-player"])).rejects.toThrow("E7_DEMO_ONLY");
  const prev=process.env.LUDI_PLAYER_CLEANUP_E7_DEMO;delete process.env.LUDI_PLAYER_CLEANUP_E7_DEMO;
  try{await expect(archivePlayerBatchInDemo(db,competition,[x.a])).rejects.toThrow("E7_DEMO_ONLY");}
  finally{process.env.LUDI_PLAYER_CLEANUP_E7_DEMO=prev;}
},120000);
