import { describe, expect, it } from "vitest";
import type { Query, Transaction, Firestore } from "firebase-admin/firestore";
import { MergeScanBudget, readMergePages, scanMergePages, discoverPlayerMergeCollections, PAGE_SIZE } from "@/src/services/player/playerMergeCollectionInventory";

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
