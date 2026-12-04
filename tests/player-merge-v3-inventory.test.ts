import { describe, expect, it, vi } from "vitest";
import type { Query, Transaction, Firestore, CollectionReference, QueryDocumentSnapshot } from "firebase-admin/firestore";
import { MergeScanBudget, MergeReadMetrics, isMergeQuotaError, readMergePages, scanMergePages, discoverPlayerMergeCollections, mergeRestoreQueries, mergeRootAndGroupReader, isRestoredMergeBackup, DISCOVERY_CONCURRENCY, PAGE_SIZE, MERGE_WORK_BUDGET_MS } from "@/src/services/player/playerMergeCollectionInventory";

function fixture(size: number) {
  const docs = Array.from({length:size}, (_,i)=>({id:String(i).padStart(6,"0"), index:i}));
  let reads = 0;
  const query = (offset=0) => ({
    orderBy:()=>query(offset), limit:()=>query(offset),
    startAfter:(last:{index:number})=>query(last.index+1),
    get:async()=>{reads++; const page=docs.slice(offset,offset+PAGE_SIZE);return {docs:page,size:page.length,empty:!page.length};},
  });
  return {query:query() as unknown as Query, docs, reads:()=>reads};
}
describe("V3-G bounded paging (simulated SDK)",()=>{
  it("reads 10001 documents exactly once in order, including the final partial page",async()=>{
    const f=fixture(10001);
    const result=await readMergePages(f.query,new MergeScanBudget());
    expect(result.docs.map(d=>d.id)).toEqual(f.docs.map(d=>d.id));
    expect(f.reads()).toBe(51);
  });
  it("does not skip an exact page boundary",async()=>{
    const f=fixture(10000); expect((await readMergePages(f.query,new MergeScanBudget())).docs.length).toBe(10000);expect(f.reads()).toBe(51);
  });
  it("fails closed over the budget rather than returning a truncated scan",async()=>{
    await expect(readMergePages(fixture(20001).query,new MergeScanBudget())).rejects.toThrow("limite");
  });
  it("shares the budget across collections",async()=>{
    const budget=new MergeScanBudget();await readMergePages(fixture(11000).query,budget);
    await expect(readMergePages(fixture(10000).query,budget)).rejects.toThrow("limite");
  });
  it("uses transaction reads for every page when restoring",async()=>{
    const f=fixture(401);let calls=0;
    const tx={get:async(q:Query)=>{calls++;return q.get();}} as unknown as Transaction;
    let total=0;for await(const page of scanMergePages(f.query,new MergeScanBudget(),tx))total+=page.length;
    expect(total).toBe(401);expect(calls).toBe(3);
  });
  it("discovers nested collections under missing ancestors with 10001 simulated refs",async()=>{
    const nested={path:"root/missing/child",id:"child",listDocuments:async()=>[]};
    const root={path:"root",id:"root",listDocuments:async()=>Array.from({length:10001},(_,i)=>({listCollections:async()=>i===10000?[nested]:[]}))};
    const db={listCollections:async()=>[root]} as unknown as Firestore;
    expect((await discoverPlayerMergeCollections(db)).nestedGroups).toEqual(["child"]);
  });
});

 describe("R3D scan metrics", () => {
  it("counts empty boundary pages and returned documents separately", async () => {
    const metrics = new MergeReadMetrics();
    await readMergePages(fixture(400).query, new MergeScanBudget(metrics));
    expect(metrics.summary()).toMatchObject({queryPages:3, documentsScanned:400});
  });
  it("counts discovery calls including missing ancestors", async () => {
    const metrics = new MergeReadMetrics();
    const child = {path:"root/missing/child",id:"child",listDocuments:async()=>[]};
    const root = {path:"root",id:"root",listDocuments:async()=>[{listCollections:async()=>[child]}]};
    await discoverPlayerMergeCollections({listCollections:async()=>[root]} as unknown as Firestore, metrics);
    expect(metrics.summary()).toMatchObject({collectionDiscoveryCalls:2,documentListCalls:2,listedDocumentRefs:1});
  });
  it("counts failed query attempts without inventing returned documents", async () => {
    const metrics = new MergeReadMetrics();
    const f = fixture(1);
    const tx = {get:async()=>{throw new Error("offline");}} as unknown as Transaction;
    await expect(async()=>{for await (const page of scanMergePages(f.query,new MergeScanBudget(metrics),tx)) { expect(page).toBeDefined(); }}).rejects.toThrow("offline");
    expect(metrics.summary()).toMatchObject({queryPages:1,documentsScanned:0});
  });
  it("recognizes quota codes without confusing authentication failures", () => {
    expect(isMergeQuotaError({code:8})).toBe(true);
    expect(isMergeQuotaError({code:"RESOURCE_EXHAUSTED"})).toBe(true);
    expect(isMergeQuotaError({code:7})).toBe(false);
    expect(isMergeQuotaError(new Error("UNAUTHORIZED"))).toBe(false);
  });
});

describe("R3D overlap reduction", () => {
  it("keeps all group names and removes only overlapping root queries", () => {
    const root = {id:"settings"} as CollectionReference;
    const other = {id:"players"} as CollectionReference;
    const group = {name:"settings"};
    const extra = {name:"versions"};
    const db = {collectionGroup:(name:string)=>name === "settings" ? group : extra} as unknown as Firestore;
    expect(mergeRestoreQueries(db,[root,other],["settings","versions","settings"])).toEqual([other,group,extra]);
  });
  it("reuses the group result and preserves root and nested documents separately", async () => {
    const docs = [{ref:{path:"settings/a"}}, {ref:{path:"users/u/settings/b"}}];
    let calls = 0;
    const q = {orderBy:()=>q,limit:()=>q,get:async()=>{calls++;return {docs,size:docs.length,empty:false};}};
    const db = {collectionGroup:()=>q} as unknown as Firestore;
    const metrics = new MergeReadMetrics();
    const reader = mergeRootAndGroupReader(db,new MergeScanBudget(metrics),["settings"]);
    expect((await reader.root({id:"settings"} as CollectionReference)).docs).toEqual([docs[0]]);
    expect((await reader.group("settings")).docs).toEqual(docs);
    expect(calls).toBe(1);
    expect(metrics.documentsScanned).toBe(2);
  });
  it("does not reuse reads across operations", async () => {
    const f = fixture(1);
    const db = {collectionGroup:()=>f.query} as unknown as Firestore;
    await mergeRootAndGroupReader(db,new MergeScanBudget(),["settings"]).group("settings");
    await mergeRootAndGroupReader(db,new MergeScanBudget(),["settings"]).group("settings");
    expect(f.reads()).toBe(2);
  });
});


describe("R3E restored audit backup exception", () => {
  const time = {isEqual: (other: unknown) => other === time};
  const snap = (path: string, data: object, updateTime = time) => ({ref:{path}, data:()=>data, createTime:time, updateTime}) as unknown as QueryDocumentSnapshot;
  const audit = (status = "restored") => snap("playerMergeAudits/a", {version:"v3-d2c2",status,restoredAt:time,affectedPaths:["matchReports/m"]});
  const backup = (path = "playerMergeAudits/a/playerMergeBackupDocuments/0", updateTime = time) => snap(path,{path:"matchReports/m",operation:"set",existed:true,before:{playerId:"other"}},updateTime);
  it("accepts an immutable backup of a restored audit", () => expect(isRestoredMergeBackup(backup(),audit())).toBe(true));
  it("blocks active and orphan audits", () => { expect(isRestoredMergeBackup(backup(),audit("completed"))).toBe(false); expect(isRestoredMergeBackup(backup(),undefined)).toBe(false); });
  it("blocks similarly named collections and deeper paths", () => { expect(isRestoredMergeBackup(backup("other/a/playerMergeBackupDocuments/0"),audit())).toBe(false); expect(isRestoredMergeBackup(backup("playerMergeAudits/a/playerMergeBackupDocuments/0/child/x"),audit())).toBe(false); });
  it("blocks a backup modified after creation", () => expect(isRestoredMergeBackup(backup(undefined,{isEqual:()=>false}),audit())).toBe(false));
  it("blocks an unlisted backup path", () => expect(isRestoredMergeBackup(snap("playerMergeAudits/a/playerMergeBackupDocuments/0",{path:"matchReports/other",operation:"set",existed:true,before:{}}),audit())).toBe(false));
});


describe("R3E wrapped quota errors", () => {
  it("recognizes wrapped quota timeout errors", () => {
    expect(isMergeQuotaError(new Error("Total timeout retrying error Error: 8 RESOURCE_EXHAUSTED: Quota exceeded."))).toBe(true);
    expect(isMergeQuotaError(new Error("Total timeout retrying error Error: 14 UNAVAILABLE"))).toBe(false);
  });
});


describe("R3E bounded discovery workers", () => {
  it("visits every ancestor exactly once with bounded concurrency and stable group order", async () => {
    let active = 0, peak = 0;
    const visited: number[] = [];
    const child = (i: number) => ({path:`root/${i}/child${i}`,id:`child${i}`,listDocuments:async()=>[]});
    const root = {path:"root",id:"root",listDocuments:async()=>Array.from({length:65},(_,i)=>({listCollections:async()=>{
      visited.push(i); active++; peak=Math.max(peak,active);
      await Promise.resolve(); active--;
      return i===0 || i===64 ? [child(i)] : [];
    }}))};
    const metrics = new MergeReadMetrics();
    const result = await discoverPlayerMergeCollections({listCollections:async()=>[root]} as unknown as Firestore,metrics);
    expect(visited).toEqual(Array.from({length:65},(_,i)=>i));
    expect(peak).toBeLessThanOrEqual(DISCOVERY_CONCURRENCY);
    expect(result.nestedGroups).toEqual(["child0","child64"]);
    expect(metrics.collectionDiscoveryCalls).toBe(66);
  });
  it("stops scheduling after a quota failure and drains in-flight requests", async () => {
    let started=0, finished=0;
    const quota=Object.assign(new Error("Quota exceeded"),{code:8});
    const root={path:"root",id:"root",listDocuments:async()=>Array.from({length:100},(_,i)=>({listCollections:async()=>{
      started++;
      try {
        if (i===0) throw quota;
        await Promise.resolve(); await Promise.resolve();
        return [];
      } finally { finished++; }
    }}))};
    const metrics = new MergeReadMetrics();
    await expect(discoverPlayerMergeCollections({listCollections:async()=>[root]} as unknown as Firestore,metrics)).rejects.toBe(quota);
    expect(started).toBeLessThanOrEqual(DISCOVERY_CONCURRENCY);
    expect(finished).toBe(started);
    expect(metrics.collectionDiscoveryCalls).toBe(started+1);
  });
  it("does not return a partial inventory on a non-quota error", async () => {
    const root={path:"root",id:"root",listDocuments:async()=>[{listCollections:async()=>{throw new Error("offline");}}]};
    await expect(discoverPlayerMergeCollections({listCollections:async()=>[root]} as unknown as Firestore)).rejects.toThrow("offline");
  });
});


describe("R3E shared operation deadline", () => {
  it("does not reset the deadline when changing scan phases", () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
    try {
      const metrics = new MergeReadMetrics();
      const first = new MergeScanBudget(metrics);
      clock.mockReturnValue(1000 + MERGE_WORK_BUDGET_MS - 1);
      first.check();
      const next = new MergeScanBudget(metrics);
      clock.mockReturnValue(1000 + MERGE_WORK_BUDGET_MS);
      expect(() => next.check()).toThrow("Tempo disponibile");
    } finally { clock.mockRestore(); }
  });
  it("does not start a discovery RPC after the deadline", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
    try {
      const metrics = new MergeReadMetrics();
      const listCollections = vi.fn(async () => []);
      clock.mockReturnValue(1000 + MERGE_WORK_BUDGET_MS);
      await expect(discoverPlayerMergeCollections({listCollections} as unknown as Firestore, metrics)).rejects.toThrow("Tempo disponibile");
      expect(listCollections).not.toHaveBeenCalled();
    } finally { clock.mockRestore(); }
  });
  it("rejects an expired page before scheduling another query", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
    try {
      const metrics = new MergeReadMetrics();
      const f = fixture(1);
      clock.mockReturnValue(1000 + MERGE_WORK_BUDGET_MS);
      await expect(readMergePages(f.query, new MergeScanBudget(metrics))).rejects.toThrow("Tempo disponibile");
      expect(f.reads()).toBe(0);
    } finally { clock.mockRestore(); }
  });
});
