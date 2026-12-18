import {test} from "vitest";
import assert from "node:assert/strict";
import {fixture,competition} from "./player-cleanup-e7-fixture";
import {buildCleanupSelectionPreview} from "../src/server/player/PlayerCleanupPreviewPlan";
import {parseCleanupPreviewResult,cleanupPreviewReasonLabel} from "../src/services/player/PlayerCleanupPreviewModel";

test("new real reference namespaces block without leaking document identifiers",()=>{
 const x=fixture("e11-reference"),y=fixture("e11-clean"),z=fixture("e11-withdrawal");
 const rows=[...x.rows,...y.rows,...z.rows,
   {path:"users/synthetic-user/settings/preferences",data:{favoritePlayers:[{competitionId:competition,playerId:x.a}]}},
   {path:"lineupAdminEdits/synthetic-edit",data:{playerId:x.b}},
   {path:"seasons/"+z.sid+"/withdrawalEffectLedgers/synthetic-ledger",data:{playerId:z.a}},
   {path:"fantasyPlayerPools/synthetic-pool",data:{playerIds:[z.b]}},
 ];
 const selection={competitionId:competition,playerIds:[x.a,x.b,y.a,z.a,z.b].sort()};
 const before=structuredClone(rows);
 const result=parseCleanupPreviewResult(buildCleanupSelectionPreview(rows,selection),selection);
 const byId=new Map(result.outcomes.map(o=>[o.playerId,o]));
 assert.equal(byId.get(x.a)?.reason,"E4_UNSUPPORTED_REFERENCE:users");
 assert.equal(byId.get(x.b)?.reason,"E4_UNSUPPORTED_REFERENCE:lineupAdminEdits");
 assert.equal(byId.get(z.a)?.reason,"E4_UNSUPPORTED_REFERENCE:seasons");
 assert.equal(byId.get(z.b)?.reason,"E4_UNSUPPORTED_REFERENCE:fantasyPlayerPools");
 assert.equal(byId.get(y.a)?.status,"compatible");
 assert.equal(result.batch.status,"blocked");
 assert.equal(result.deletionAuthorized,false);
 assert.ok(!JSON.stringify(result).includes("synthetic-user"));
 assert.ok(!JSON.stringify(result).includes("synthetic-ledger"));
 assert.deepEqual(rows,before);
});

test("shadow index block is recognized without authorization",()=>{
 const x=fixture("e11-index");
 const selection={competitionId:competition,playerIds:[x.a]};
 const reason="PREVIEW_ACTIVE_SHADOW_INDEX";
 const result={...selection,diagnosticOnly:true,deletionAuthorized:false,consistentSnapshot:false,coverage:"TARGETED_ONLY",
   documentsRead:1,outcomes:[{playerId:x.a,status:"blocked",reason,appearances:null,reports:null,documents:null}],
   batch:{status:"blocked",reason,documents:null}};
 assert.deepEqual(parseCleanupPreviewResult(result,selection),result);
 assert.match(cleanupPreviewReasonLabel(reason),/Indice sperimentale/);
 assert.throws(()=>parseCleanupPreviewResult({...result,deletionAuthorized:true},selection),/PREVIEW_INVALID_RESULT/);
});
