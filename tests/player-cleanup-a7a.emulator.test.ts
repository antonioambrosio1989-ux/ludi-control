import { beforeAll, afterAll, test, expect } from "vitest";
import { initializeApp, deleteApp, type App } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { randomUUID } from "node:crypto";
import { DEMO_PROJECT } from "../src/services/player/playerMergeSafety";
import { prepareArchiveJob } from "../src/server/player/PlayerCleanupAutonomousArchive";
import { prepareRestoreJob } from "../src/server/player/PlayerCleanupAutonomousRestore";
import { assertAutonomousJobDemo, assertAutonomousJobWorker, claimJob, getStoredJob, claimBoundJob, beginMutation } from "../src/server/player/PlayerCleanupAutonomousJobs";
import { archiveFinalForJob, FINAL_EPOCH_PATH, prepareFinal } from "../src/server/player/PlayerCleanupMaintenance";
import { PLAYER_WRITE_MUTEX } from "../src/server/player/PlayerWriteCoordination";
import { confirmStoredJob, runStoredJob, recoverStoredJob } from "../src/server/player/PlayerCleanupAutonomousStored";
import { fixture, competition } from "./player-cleanup-e7-fixture";

let db:Firestore,app:App;
beforeAll(async()=>{
 if(process.env.LUDI_CLEANUP_AUTONOMOUS_REHEARSAL!=="1" ||
    process.env.GCLOUD_PROJECT!==DEMO_PROJECT || process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:8188" ||
    process.env.FIREBASE_AUTH_EMULATOR_HOST!=="127.0.0.1:9198" || process.env.NODE_ENV!=="test")
    throw Error("A7A LOCAL REHEARSAL ONLY");
 app=initializeApp({projectId:DEMO_PROJECT},"cleanup-a7a");db=getFirestore(app,"default");
 expect(assertAutonomousJobWorker(db)).toBe("production");
 expect(await db.listCollections()).toHaveLength(0);
 await db.doc(FINAL_EPOCH_PATH).create({kind:"cleanup-public-epoch-v1",epoch:1});
 await db.doc("admins/alice").create({active:true});
 await db.doc("admins/bob").create({active:true});
});
afterAll(async()=>{if(db)await db.terminate();if(app)await deleteApp(app);});
async function prepared(tag:string){
 const original=fixture(tag);
 const x=JSON.parse(JSON.stringify(original).replaceAll("cleanup-e4-fixture-","cleanup-rehearsal-")) as typeof original;
 for(const row of x.rows){
  delete row.data.syntheticCleanupFixture;
  if(row.path.startsWith("seasonPlayerKeys/"))
   row.path="seasonPlayerKeys/sp_"+Buffer.from(JSON.stringify([row.data.seasonId,row.data.playerId])).toString("base64url");
 }
 const batch=db.batch(),id=randomUUID(),ids=[x.a,x.b];
 for(const row of x.rows)batch.create(db.doc(row.path),row.data);
 await batch.commit();
 const {plan}=await prepareArchiveJob(db,"alice",id,competition,ids);
 return {x,id,ids,plan};
}
const epoch=async()=> (await db.doc(FINAL_EPOCH_PATH).get()).get("epoch");
const locked=async()=> (await db.doc(PLAYER_WRITE_MUTEX).get()).exists;
test("rehearsal cannot enable the HTTP demo gate or the real maintenance gate",async()=>{
 expect(()=>assertAutonomousJobDemo(db)).toThrow("AUTONOMOUS_DEMO_ONLY");
 await expect(prepareFinal(db,{mode:"production"},competition,["cleanup-rehearsal-x"])).rejects.toThrow("FINAL_MAINTENANCE_ONLY");
 await expect(prepareArchiveJob(db,"alice",randomUUID(),competition,["actual-player"])).rejects.toThrow("FINAL_SYNTHETIC_ONLY");
 await expect(prepareArchiveJob(db,"alice",randomUUID(),competition,[fixture("x").a])).rejects.toThrow("FINAL_SYNTHETIC_ONLY");
 await expect(claimJob(db,randomUUID())).rejects.toThrow("AUTONOMOUS_DEMO_ONLY");
 expect(await locked()).toBe(false);expect(await epoch()).toBe(1);
});
test("production-shaped rows, immutable selection, archive and exact restore",async()=>{
 const {x,id,ids,plan}=await prepared("a7a");
 const e=await epoch();
 expect(plan.productionWriteAuthorized).toBe(false);
 await expect(confirmStoredJob(db,"bob",id,plan.digest)).rejects.toThrow("JOB_FORBIDDEN");
 await confirmStoredJob(db,"alice",id,plan.digest);
 const archived=await runStoredJob(db,"alice",id);
 expect(archived.status).toBe("committed");
 expect(await runStoredJob(db,"alice",id)).toEqual(archived);
 expect(await epoch()).toBe(e+1);expect(await locked()).toBe(false);
 const audit=db.doc("playerCleanupFinalAudits/"+plan.batchId);
 expect((await audit.get()).get("syntheticCleanupFixture")).toBe(false);
 for(const player of ids){
  expect((await db.doc("players/"+player).get()).exists).toBe(false);
  expect((await db.doc("playerMergeTombstones/"+player).get()).get("syntheticCleanupFixture")).toBe(false);
 }
 expect((await audit.collection("backups").get()).size).toBe(plan.changedDocuments);
 const rid=randomUUID(),rest=await prepareRestoreJob(db,"alice",rid,competition,ids);
 await confirmStoredJob(db,"alice",rid,rest.plan.digest);
 expect((await runStoredJob(db,"alice",rid)).status).toBe("committed");
 expect(await epoch()).toBe(e+2);expect(await locked()).toBe(false);
 for(const row of x.rows)expect((await db.doc(row.path).get()).data()).toEqual(row.data);
 for(const player of ids)expect((await db.doc("playerMergeTombstones/"+player).get()).exists).toBe(false);
 expect((await audit.get()).get("status")).toBe("restored");
});
test("recovery fences the interrupted worker without mutation",async()=>{
 const {x,id,ids,plan}=await prepared("a7a-recover"),e=await epoch();
 await confirmStoredJob(db,"alice",id,plan.digest);
 const {binding}=await getStoredJob(db,"alice",id);
 const {token}=await claimBoundJob(db,"alice",id,binding);
 await beginMutation(db,id,token);
 expect((await recoverStoredJob(db,"alice",id)).status).toBe("recovered_without_commit");
 await expect(archiveFinalForJob(db,id,token,competition,ids,plan.digest)).rejects.toThrow("JOB_INVALID_STATE");
 expect(await locked()).toBe(false);expect(await epoch()).toBe(e);
 for(const row of x.rows)expect((await db.doc(row.path).get()).data()).toEqual(row.data);
});
