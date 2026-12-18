import {beforeAll,afterAll,test,expect} from "vitest";
import {initializeApp,deleteApp,type App} from "firebase-admin/app";
import {getFirestore,type Firestore} from "firebase-admin/firestore";
import {readCleanupSelectionPreview,cleanupPreviewGroupNames,assertCleanupPreviewRootsStable} from "../src/server/player/PlayerCleanupPreviewServer";
import {parseExpandedCleanupPreviewResult,parseCleanupPreviewSelection,cleanupPreviewGroupLabel} from "../src/services/player/PlayerCleanupPreviewModel";
import {fixture,competition} from "./player-cleanup-e7-fixture";

const project="demo-ludi-player-preview-e14";
let app:App,db:Firestore;
beforeAll(async()=>{
 if(process.env.LUDI_E14_ISOLATED!=="1"||process.env.GCLOUD_PROJECT!==project||!/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST??"")||!/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST??""))throw Error("E14 DEMO ONLY");
 app=initializeApp({projectId:project},"cleanup-preview-e14");
 db=getFirestore(app,"default");
 expect(Reflect.get(db,"projectId")).toBe(project);
 expect(await db.listCollections()).toHaveLength(0);
},120000);
afterAll(async()=>{if(db)await db.terminate();if(app)await deleteApp(app);});

test("extended groups include all observed roots and reject unstable or oversized inventory",()=>{
 const groups=cleanupPreviewGroupNames(["players","unlistedSyntheticRoot","players"]);
 expect(groups).toContain("players");expect(groups).toContain("unlistedSyntheticRoot");expect(groups).toContain("teamContacts");
 expect(new Set(groups).size).toBe(groups.length);
 expect(()=>cleanupPreviewGroupNames(Array.from({length:201},(_,i)=>"extra"+i))).toThrow("PREVIEW_NAMESPACE_LIMIT");
 expect(()=>assertCleanupPreviewRootsStable(["a","b"],["b","a"])).not.toThrow();
 expect(()=>assertCleanupPreviewRootsStable(["a"],["a","b"])).toThrow("PREVIEW_ROOTS_CHANGED");
});
test("real expanded inventory blocks extra references, groups A/B, and leaves documents unchanged",async()=>{
 const x=fixture("e14-refs"),y=fixture("e14-clean"),zero="cleanup-e4-fixture-e14-zero";
 const rows=[...x.rows,...y.rows,
   {path:"unlistedSyntheticRoot/private-doc",data:{playerId:x.a,syntheticCleanupFixture:true}},
   {path:"seasons/missing-parent/teamContacts/private-contact",data:{playerId:x.b,syntheticCleanupFixture:true}},
   {path:"players/"+zero,data:{firstName:"Test",lastName:"Zero",competitionId:competition,syntheticCleanupFixture:true}}];
 const batch=db.batch();for(const row of rows)batch.create(db.doc(row.path),row.data);await batch.commit();
 const initial=await Promise.all(rows.map(row=>db.doc(row.path).get()));
 const rootNames=(await db.listCollections()).map(c=>c.id).sort();
 const sel=parseCleanupPreviewSelection(competition,[x.a,x.b,y.a,zero]);
 const r=parseExpandedCleanupPreviewResult(await readCleanupSelectionPreview(db,sel),sel);
 const map=new Map(r.outcomes.map(o=>[o.playerId,o]));
 expect(r.inventory).toEqual({scope:"ALL_OBSERVED_ROOTS_AND_KNOWN_GROUPS",observedRoots:rootNames.length,
   knownGroups:cleanupPreviewGroupNames(rootNames).length,unknownNestedGroupsNotCertified:true});
 expect(r.documentsRead).toBe(rows.length);
 expect(map.get(x.a)?.reason).toBe("E4_UNSUPPORTED_REFERENCE:unlistedSyntheticRoot");
 expect(map.get(x.b)?.reason).toBe("E4_UNSUPPORTED_REFERENCE:seasons");
 expect(map.get(y.a)?.status).toBe("compatible");
 expect(map.get(zero)?.status).toBe("compatible");
 expect(cleanupPreviewGroupLabel(map.get(zero)!)).toContain("Gruppo A");
 expect(cleanupPreviewGroupLabel(map.get(y.a)!)).toContain("Gruppo B");
 expect(r.batch.status).toBe("blocked");expect(r.deletionAuthorized).toBe(false);
 expect(JSON.stringify(r)).not.toContain("private-doc");expect(JSON.stringify(r)).not.toContain("private-contact");
 const clean=parseCleanupPreviewSelection(competition,[y.a,zero]);
 const ok=parseExpandedCleanupPreviewResult(await readCleanupSelectionPreview(db,clean),clean);
 expect(ok.batch.status).toBe("compatible");expect(ok.deletionAuthorized).toBe(false);
 for(const snap of initial){
   const current=await snap.ref.get();
   expect(current.data()).toEqual(snap.data());
   expect(current.updateTime?.isEqual(snap.updateTime!)).toBe(true);
 }
 expect((await db.listCollections()).map(c=>c.id).sort()).toEqual(rootNames);
 expect((await db.doc("playerMergeLocks/global").get()).exists).toBe(false);
 const shadow=db.doc("playerMergeShadowIndexState/global");
 await shadow.create({coverage:"partial",authorization:false,syntheticCleanupFixture:true});
 const blocked=parseExpandedCleanupPreviewResult(await readCleanupSelectionPreview(db,clean),clean);
 expect(blocked.batch.reason).toBe("PREVIEW_ACTIVE_SHADOW_INDEX");
 expect(blocked.deletionAuthorized).toBe(false);
},120000);
