import {test} from "vitest";
import assert from "node:assert/strict";
import {fixture,competition} from "./player-cleanup-e7-fixture";
import {buildCleanupSelectionPreview} from "../src/server/player/PlayerCleanupPreviewPlan";
import {cleanupPreviewGroupLabel,parseExpandedCleanupPreviewResult,parseCleanupPreviewSelection} from "../src/services/player/PlayerCleanupPreviewModel";
const inventory={scope:"ALL_OBSERVED_ROOTS_AND_KNOWN_GROUPS" as const,observedRoots:62,knownGroups:125,unknownNestedGroupsNotCertified:true as const};
test("expanded contract distinguishes zero-presence and reports without authorizing deletion",()=>{
 const x=fixture("e14-contract"),zero="cleanup-e4-fixture-e14-zero";
 const rows=[...x.rows,{path:"players/"+zero,data:{firstName:"Test",lastName:"Zero",competitionId:competition}}];
 const selection=parseCleanupPreviewSelection(competition,[zero,x.a]);
 const p=buildCleanupSelectionPreview(rows,selection);
 const extended={...p,inventory};
 const r=parseExpandedCleanupPreviewResult(extended,selection);
 assert.equal(r.batch.status,"compatible");
 assert.equal(r.deletionAuthorized,false);
 assert.equal(cleanupPreviewGroupLabel(r.outcomes.find(o=>o.playerId===zero)!),"Gruppo A · Nessuna presenza");
 assert.equal(cleanupPreviewGroupLabel(r.outcomes.find(o=>o.playerId===x.a)!),"Gruppo B · Conservazione tabellini");
 assert.throws(()=>parseExpandedCleanupPreviewResult(p,selection),/PREVIEW_INVALID_RESULT/);
 assert.throws(()=>parseExpandedCleanupPreviewResult({...extended,deletionAuthorized:true},selection),/PREVIEW_INVALID_RESULT/);
 for(const bad of [{...inventory,knownGroups:201},{...inventory,knownGroups:61},{...inventory,unknownNestedGroupsNotCertified:false}]){
   assert.throws(()=>parseExpandedCleanupPreviewResult({...extended,inventory:bad},selection),/PREVIEW_INVALID_RESULT/);
 }
});
test("early shadow-index block remains valid but cannot become a compatible old response",()=>{
 const x=fixture("e14-shadow");
 const selection=parseCleanupPreviewSelection(competition,[x.a]);
 const reason="PREVIEW_ACTIVE_SHADOW_INDEX";
 const p={...selection,coverage:"TARGETED_ONLY",consistentSnapshot:false,diagnosticOnly:true,deletionAuthorized:false,documentsRead:1,
   outcomes:[{playerId:x.a,status:"blocked",reason,appearances:null,reports:null,documents:null}],
   batch:{status:"blocked",reason,documents:null}};
 assert.deepEqual(parseExpandedCleanupPreviewResult(p,selection),p);
 assert.equal(cleanupPreviewGroupLabel(parseExpandedCleanupPreviewResult(p,selection).outcomes[0]),"");
 assert.throws(()=>parseExpandedCleanupPreviewResult({...p,batch:{status:"blocked",reason:"PREVIEW_INDIVIDUAL_BLOCK",documents:null}},selection),/PREVIEW_INVALID_RESULT/);
});
test("root and nested known-group references block the batch and no private paths leak",()=>{
 const x=fixture("e14-refs"),y=fixture("e14-clean");
 const rows=[...x.rows,...y.rows,
   {path:"unlistedSyntheticRoot/private-doc",data:{playerId:x.a}},
   {path:"seasons/missing-parent/teamContacts/private-contact",data:{playerId:x.b}}];
 const selection=parseCleanupPreviewSelection(competition,[x.a,x.b,y.a]);
 const p=parseExpandedCleanupPreviewResult({...buildCleanupSelectionPreview(rows,selection),inventory},selection);
 assert.equal(p.batch.status,"blocked");
 assert.equal(p.outcomes.find(o=>o.playerId===x.a)?.reason,"E4_UNSUPPORTED_REFERENCE:unlistedSyntheticRoot");
 assert.equal(p.outcomes.find(o=>o.playerId===x.b)?.reason,"E4_UNSUPPORTED_REFERENCE:seasons");
 assert.equal(p.outcomes.find(o=>o.playerId===y.a)?.status,"compatible");
 assert.ok(!JSON.stringify(p).includes("private-doc"));
 assert.ok(!JSON.stringify(p).includes("private-contact"));
});
