import {beforeAll,afterAll,test,expect} from "vitest";
import {initializeApp,deleteApp,type App} from "firebase-admin/app";
import {getFirestore,type Firestore} from "firebase-admin/firestore";
import {readCleanupSelectionPreview} from "../src/server/player/PlayerCleanupPreviewServer";
import {fixture,competition} from "./player-cleanup-e7-fixture";
const project="demo-ludi-player-preview-e10";
let app:App,db:Firestore;
beforeAll(async()=>{
 if(process.env.LUDI_E10_ISOLATED!=="1"||process.env.GCLOUD_PROJECT!==project||!/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST??"")||!/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST??""))throw Error("E10 DEMO ONLY");
 app=initializeApp({projectId:project},"cleanup-preview-e10");
 db=getFirestore(app,"default");
 expect(Reflect.get(db,"projectId")).toBe(project);
 expect(await db.listCollections()).toHaveLength(0);
},120000);
afterAll(async()=>{if(db)await db.terminate();if(app)await deleteApp(app);});
test("targeted preview reads actual Firestore fixtures without changing a document",async()=>{
 const x=fixture("emu-preview"),batch=db.batch();
 for(const row of x.rows)batch.create(db.doc(row.path),row.data);
 await batch.commit();
 const originals=await Promise.all(x.rows.map(row=>db.doc(row.path).get()));
 const rootNames=(await db.listCollections()).map(c=>c.id).sort();
 const r=await readCleanupSelectionPreview(db,{competitionId:competition,playerIds:[x.a,x.b]});
 expect(r.batch).toEqual({status:"compatible",reason:null,documents:10});
 expect(r.deletionAuthorized).toBe(false);expect(r.coverage).toBe("TARGETED_ONLY");
 expect(r.outcomes.every(o=>o.status==="compatible")).toBe(true);
 for(let i=0;i<originals.length;i++){
   const current=await originals[i].ref.get();
   expect(current.data()).toEqual(originals[i].data());
   expect(current.updateTime?.isEqual(originals[i].updateTime!)).toBe(true);
 }
 expect((await db.listCollections()).map(c=>c.id).sort()).toEqual(rootNames);
 expect((await db.doc("playerMergeLocks/global").get()).exists).toBe(false);
},120000);
