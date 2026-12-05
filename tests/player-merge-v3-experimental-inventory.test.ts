import { describe, expect, it, vi, afterEach } from "vitest";
import type { Firestore } from "firebase-admin/firestore";
import { compareExperimentalSnapshots, scanExperimentalKnownGroups, compareExperimentalInventory } from "@/src/services/player/playerMergeExperimentalInventory";
import { EXPERIMENTAL_COLLECTION_IDS } from "@/src/services/player/playerMergeExperimentalManifest";

afterEach(() => vi.unstubAllEnvs());
function demo() {
  vi.stubEnv("GCLOUD_PROJECT", "demo-ludi-player-merge-v3");
  vi.stubEnv("FIRESTORE_EMULATOR_HOST", "127.0.0.1:8188");
  vi.stubEnv("FIREBASE_AUTH_EMULATOR_HOST", "127.0.0.1:9099");
}
function fixture(size: number, unknown = false) {
  const docs = Array.from({length: size}, (_, i) => ({ref:{path:`players/${i}`}, data:()=>({playerId: `p${i}`}), index:i}));
  const nested = {ref:{path:`players/missing/${unknown ? "legacyUnknown" : "versions"}/v`},data:()=>({playerId:"p0"}),index:0};
  function query(items: typeof docs, offset=0) {
    return {orderBy:()=>query(items,offset),limit:()=>query(items,offset),startAfter:(last:{index:number})=>query(items,last.index+1),get:async()=>{
      const page=items.slice(offset,offset+200);return {docs:page,size:page.length,empty:!page.length};
    }};
  }
  const child = {id:unknown?"legacyUnknown":"versions",path:nested.ref.path.split("/").slice(0,-1).join("/"),listDocuments:async()=>[{listCollections:async()=>[]}]};
  const root = {id:"players",path:"players",...query(docs),listDocuments:async()=>[...docs.map(()=>({listCollections:async()=>[]})),{listCollections:async()=>[child]}]};
  const db = {projectId:"demo-ludi-player-merge-v3",listCollections:async()=>[root],collectionGroup:(id:string)=>query(id==="players"?docs:id===child.id?[nested]:[])} as unknown as Firestore;
  return db;
}
describe("R4.4C.2 experimental inventory",()=>{
  it("keeps 121 unique known IDs including Final Stage communications",()=>{expect(new Set(EXPERIMENTAL_COLLECTION_IDS).size).toBe(121);expect(EXPERIMENTAL_COLLECTION_IDS).toContain("finalStageOfficialCommunications");});
  it("rejects non-demo before reading",async()=>{vi.stubEnv("GCLOUD_PROJECT","ludi-os");await expect(scanExperimentalKnownGroups(fixture(1))).rejects.toThrow("demo");});
  it("compares 10001 documents plus nested document under missing ancestor (mock SDK)",async()=>{demo();const r=await compareExperimentalInventory(fixture(10001));expect(r).toMatchObject({referenceCount:10002,candidateCount:10002,equivalent:true,authorization:false,exhaustive:false});});
  it("detects unknown nested collection",async()=>{demo();expect(await compareExperimentalInventory(fixture(1,true))).toMatchObject({equivalent:false,missing:1,unknownGroups:["legacyUnknown"],authorization:false});});
  it("detects changed values even with equal paths",()=>{expect(compareExperimentalSnapshots(new Map([["players/a",{playerId:"a"}]]),new Map([["players/a",{playerId:"b"}]]))).toMatchObject({changed:1,equivalent:false,authorization:false});});
  it("rejects document budget overflow",async()=>{demo();await expect(scanExperimentalKnownGroups(fixture(20001))).rejects.toThrow("limite");});
  it("rejects unknown roots",async()=>{demo();const db=fixture(1);vi.spyOn(db,"listCollections").mockResolvedValue([{id:"legacyUnknown"}] as never);await expect(scanExperimentalKnownGroups(db)).rejects.toThrow("Unknown root");});
  it("propagates read failures",async()=>{demo();const db=fixture(1);vi.spyOn(db,"listCollections").mockRejectedValue(new Error("offline"));await expect(scanExperimentalKnownGroups(db)).rejects.toThrow("offline");});
});
