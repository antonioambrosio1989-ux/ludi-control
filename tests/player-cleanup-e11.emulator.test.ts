import {beforeAll,afterAll,test,expect} from "vitest";
import {initializeApp,deleteApp,type App} from "firebase-admin/app";
import {getFirestore,type Firestore} from "firebase-admin/firestore";
import {readCleanupSelectionPreview,CLEANUP_PREVIEW_EXTRA_ROOTS,CLEANUP_PREVIEW_GROUPS} from "../src/server/player/PlayerCleanupPreviewServer";
import {parseCleanupPreviewResult} from "../src/services/player/PlayerCleanupPreviewModel";
import {fixture,competition} from "./player-cleanup-e7-fixture";

const project="demo-ludi-player-preview-e11";
let app:App,db:Firestore;
beforeAll(async()=>{
 if(process.env.LUDI_E11_ISOLATED!=="1"||process.env.GCLOUD_PROJECT!==project||!/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST??"")||!/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST??""))throw Error("E11 DEMO ONLY");
 app=initializeApp({projectId:project},"cleanup-preview-e11");
 db=getFirestore(app,"default");
 expect(Reflect.get(db,"projectId")).toBe(project);
 expect(await db.listCollections()).toHaveLength(0);
},120000);
afterAll(async()=>{if(db)await db.terminate();if(app)await deleteApp(app);});

test("extended preview detects previously omitted references and never modifies data",async()=>{
 const x=fixture("e11-reference"),y=fixture("e11-clean"),z=fixture("e11-withdrawal");
 const rows=[...x.rows,...y.rows,...z.rows,
   {path:"users/synthetic-user/settings/preferences",data:{favoritePlayers:[{competitionId:competition,playerId:x.a}],syntheticCleanupFixture:true}},
   {path:"lineupAdminEdits/synthetic-edit",data:{playerId:x.b,syntheticCleanupFixture:true}},
   {path:"seasons/"+z.sid+"/withdrawalEffectLedgers/synthetic-ledger",data:{playerId:z.a,syntheticCleanupFixture:true}},
   {path:"fantasyPlayerPools/synthetic-pool",data:{playerIds:[z.b],syntheticCleanupFixture:true}},
 ];
 const batch=db.batch();
 for(const row of rows)batch.create(db.doc(row.path),row.data);
 await batch.commit();
 const initial=await Promise.all(rows.map(row=>db.doc(row.path).get()));
 const rootNames=(await db.listCollections()).map(c=>c.id).sort();
 expect(CLEANUP_PREVIEW_GROUPS).toContain("settings");
 expect(CLEANUP_PREVIEW_EXTRA_ROOTS).toContain("lineupAdminEdits");
 const selection={competitionId:competition,playerIds:[x.a,x.b,y.a,z.a,z.b].sort()};
 const r=parseCleanupPreviewResult(await readCleanupSelectionPreview(db,selection),selection);
 const result=new Map(r.outcomes.map(o=>[o.playerId,o]));
 expect(result.get(x.a)?.reason).toBe("E4_UNSUPPORTED_REFERENCE:users");
 expect(result.get(x.b)?.reason).toBe("E4_UNSUPPORTED_REFERENCE:lineupAdminEdits");
 expect(result.get(z.a)?.reason).toBe("E4_UNSUPPORTED_REFERENCE:seasons");
 expect(result.get(z.b)?.reason).toBe("E4_UNSUPPORTED_REFERENCE:fantasyPlayerPools");
 expect(result.get(y.a)?.status).toBe("compatible");
 expect(r.batch.status).toBe("blocked");
 expect(r.deletionAuthorized).toBe(false);expect(r.coverage).toBe("TARGETED_ONLY");
 expect(JSON.stringify(r)).not.toContain("synthetic-user");
 expect(JSON.stringify(r)).not.toContain("synthetic-ledger");
 for(const snap of initial){
   const current=await snap.ref.get();
   expect(current.data()).toEqual(snap.data());
   expect(current.updateTime?.isEqual(snap.updateTime!)).toBe(true);
 }
 expect((await db.listCollections()).map(c=>c.id).sort()).toEqual(rootNames);
 expect((await db.doc("playerMergeLocks/global").get()).exists).toBe(false);

 // E7 rejects a present shadow index. The preview must not mark such a plan
 // compatible, even when the candidate itself has no conflicting reference.
 const shadow=db.doc("playerMergeShadowIndexState/global");
 await shadow.create({coverage:"partial",authorization:false,syntheticCleanupFixture:true});
 const before=await shadow.get();
 const sel={competitionId:competition,playerIds:[y.a]};
 const blocked=parseCleanupPreviewResult(await readCleanupSelectionPreview(db,sel),sel);
 expect(blocked.batch.reason).toBe("PREVIEW_ACTIVE_SHADOW_INDEX");
 expect(blocked.outcomes[0].reason).toBe("PREVIEW_ACTIVE_SHADOW_INDEX");
 expect(blocked.deletionAuthorized).toBe(false);
 expect((await shadow.get()).updateTime?.isEqual(before.updateTime!)).toBe(true);
},120000);
