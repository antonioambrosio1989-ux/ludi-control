import { test } from "vitest";
import assert from "node:assert/strict";
import { fixture, competition } from "./player-cleanup-e7-fixture";
import { parseCleanupPreviewSelection, parseCleanupPreviewResult } from "../src/services/player/PlayerCleanupPreviewModel";
import { buildCleanupSelectionPreview } from "../src/server/player/PlayerCleanupPreviewPlan";
test("selection preview uses the same E7 plan for shared reports, without returning data",()=>{
 const x=fixture("preview"),before=structuredClone(x.rows);
 const sel=parseCleanupPreviewSelection(competition,[x.b,x.a]);
 const p=buildCleanupSelectionPreview(x.rows,sel);
 assert.deepEqual(p.batch,{status:"compatible",reason:null,documents:10});
 assert.equal(p.outcomes.length,2);
 assert.ok(p.outcomes.every(o=>o.appearances===1&&o.reports===1&&o.status==="compatible"));
 assert.deepEqual(parseCleanupPreviewResult(p,sel),p);
 assert.equal(p.deletionAuthorized,false);
 assert.equal(p.coverage,"TARGETED_ONLY");
 assert.deepEqual(x.rows,before);
 assert.ok(!JSON.stringify(p).includes("Mario Rossi"));
 assert.ok(!JSON.stringify(p).includes("players/"));
});
test("one blocked player blocks the whole batch and no private paths leak",()=>{
 const x=fixture("block");
 x.rows.push({path:"unknown/private-doc/nested/ref",data:{playerId:x.a}});
 const sel=parseCleanupPreviewSelection(competition,[x.a,x.b]),p=buildCleanupSelectionPreview(x.rows,sel);
 assert.equal(p.outcomes.find(o=>o.playerId===x.a)?.reason,"E4_UNSUPPORTED_REFERENCE:unknown");
 assert.equal(p.outcomes.find(o=>o.playerId===x.b)?.status,"compatible");
 assert.equal(p.batch.status,"blocked");
 assert.ok(!JSON.stringify(p).includes("private-doc"));
 assert.deepEqual(parseCleanupPreviewResult(p,sel),p);
});
test("roster change or stale selection never authorizes",()=>{
 const x=fixture("stale");
 x.rows.find(r=>r.path.startsWith("seasonPlayers/")&&r.data.playerId===x.a)!.data.status="active";
 const sel=parseCleanupPreviewSelection(competition,[x.a,x.b]);
 const p=buildCleanupSelectionPreview(x.rows,sel);
 assert.equal(p.outcomes[0].reason,"E4_NOT_ELIGIBLE");
 assert.throws(()=>parseCleanupPreviewResult(p,parseCleanupPreviewSelection(competition,[x.a])),/PREVIEW_INVALID_RESULT/);
 assert.throws(()=>parseCleanupPreviewResult({...p,deletionAuthorized:true},sel),/PREVIEW_INVALID_RESULT/);
 assert.throws(()=>parseCleanupPreviewResult({...p,coverage:"COMPLETE"},sel),/PREVIEW_INVALID_RESULT/);
});
test("invalid selections, duplicate ids, foreign competition and one blocked batch",()=>{
 const x=fixture("invalid");
 for(const ids of [[],[x.a,x.a],["wrong/path"],["1","2","3","4","5","6"]])assert.throws(()=>parseCleanupPreviewSelection(competition,ids),/PREVIEW_INVALID_SELECTION/);
 const foreign=parseCleanupPreviewSelection("other",[x.a]);
 assert.equal(buildCleanupSelectionPreview(x.rows,foreign).batch.status,"blocked");
});
