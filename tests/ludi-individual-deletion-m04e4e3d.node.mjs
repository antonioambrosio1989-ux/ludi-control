import test from "node:test";
import assert from "node:assert/strict";
import {registerHooks} from "node:module";
import {readFileSync} from "node:fs";
registerHooks({resolve(s,c,n){if(s.startsWith(".")&&!s.endsWith(".ts")&&/IndividualDeletionMergeGuard\.ts$/.test(c.parentURL??""))return n(s+".ts",c);return n(s,c);}});
const {assertIndividualMergeAvailable:guard,INDIVIDUAL_MERGE_MARKER_LIMIT:limit}=await import("../src/services/player/IndividualDeletionMergeGuard.ts");
const {individualSeasonDeletionTombstone:marker}=await import("../src/services/player/IndividualDeletionTombstone.ts");
const doc=(id,season="history")=>{const m=marker(id,"league",season,"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");return {ref:{path:m.path},data:()=>m.after}};
const fixture=docs=>({collection(name){assert.equal(name,"individualPlayerSeasonTombstones");return {limit(n){assert.equal(n,limit+1);return {get:async()=>({docs,size:docs.length})}}}}});
test("no marker or unrelated identities allow merge; both identities blocked across seasons",async()=>{
 await guard(fixture([]),["a","b"]);
 await guard(fixture([doc("c")]),["a","b"]);
 for(const id of ["a","b"]) for(const season of ["current","history"]) await assert.rejects(guard(fixture([doc(id,season)]),["a","b"]),/B2/);
});
test("malformed document including absent playerId never bypasses guard",async()=>{
 await assert.rejects(guard(fixture([{ref:{path:"individualPlayerSeasonTombstones/wrong"},data:()=>({})}]),["a","b"]),/incoerente/);
 const d=doc("c");await assert.rejects(guard(fixture([{...d,data:()=>({...d.data(),playerId:"a"})}]),["a","b"]),/incoerente/);
});
test("bounded registry and invalid IDs fail closed",async()=>{
 await assert.rejects(guard(fixture(Array.from({length:limit+1},(_,i)=>doc("p"+i))),["a","b"]),/limite/);
 await assert.rejects(guard(fixture([]),["a","a"]),/Identita/);
 await assert.rejects(guard(fixture([]),["a","b/c"]),/Identita/);
});
test("transaction is authoritative and errors propagate",async()=>{
 const db=fixture([]);let calls=0;
 const tx={get:async()=>{calls++;return {size:1,docs:[doc("b")]}}};
 await assert.rejects(guard(db,["a","b"],tx),/B2/);assert.equal(calls,1);
 await assert.rejects(guard(db,["a","b"],{get:async()=>{throw Error("READ_FAILED")}}),/READ_FAILED/);
});
test("real endpoints protect preview plus committing transaction and preserve demo-only gate",()=>{
 const route=readFileSync(new URL("../app/api/admin/player-merge/route.ts",import.meta.url),"utf8");
 const restore=readFileSync(new URL("../src/services/player/playerMergeRestore.ts",import.meta.url),"utf8");
 assert.ok(route.includes("await assertIndividualMergeAvailable(adminDb, [sourceId, targetId], undefined, metrics)"));
 assert.ok(route.includes("await assertIndividualMergeAvailable(adminDb, [sourceId, targetId], tx, metrics)"));
 assert.ok(route.includes('input.action === "apply" && !applyAllowed'));
 assert.ok(restore.includes("await assertIndividualMergeAvailable(db, [data.sourcePlayerId, data.targetPlayerId], tx, metrics)"));
 assert.ok(restore.includes("required(!targetMarker.exists"));
 assert.ok(restore.includes("canApplyMergeInDemo(process.env, projectId)"));
});
