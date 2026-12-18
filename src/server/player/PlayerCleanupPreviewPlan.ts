import { planPlayerCleanupArchive, cleanupContains, type CleanupDocument } from "../../services/player/PlayerCleanupArchivePlan";
import { planPlayerCleanupBatch } from "../../services/player/PlayerCleanupBatchPlan";
import { parseCleanupPreviewSelection, type CleanupPreviewSelection, type CleanupPreviewResult } from "../../services/player/PlayerCleanupPreviewModel";
function safeReason(error:unknown):string{
 const message=error instanceof Error?error.message:"";
 const match=/^(E4_[A-Z0-9_]+|E7_[A-Z0-9_]+|DELETE_DIAGNOSTIC_[A-Z0-9_]+)(?::([^/]+))?/.exec(message);
 if(!match)return "PREVIEW_UNCLASSIFIED_BLOCK";
 if((match[1]==="E4_UNSUPPORTED_REFERENCE"||match[1]==="E7_REMAINING_REFERENCE")&&match[2]&&/^[A-Za-z0-9_-]{1,80}$/.test(match[2]))return match[1]+":"+match[2];
 return match[1];
}
/** Never return documents, original or converted data, or any authorization. */
export function buildCleanupSelectionPreview(documents:CleanupDocument[],input:CleanupPreviewSelection,contains=cleanupContains):CleanupPreviewResult{
 const selection=parseCleanupPreviewSelection(input.competitionId,input.playerIds);
 const outcomes:CleanupPreviewResult["outcomes"]=selection.playerIds.map(playerId=>{
   try{
     const p=planPlayerCleanupArchive(documents,selection.competitionId,playerId,contains);
     return {playerId,status:"compatible",reason:null,appearances:p.appearances,reports:p.convertedReports,documents:p.changes.length};
   }catch(error){return {playerId,status:"blocked",reason:safeReason(error),appearances:null,reports:null,documents:null};}
 });
 let batch:CleanupPreviewResult["batch"]={status:"blocked",reason:"PREVIEW_INDIVIDUAL_BLOCK",documents:null};
 if(outcomes.every(o=>o.status==="compatible")){
   try{
     const p=planPlayerCleanupBatch(documents,selection.competitionId,selection.playerIds,contains);
     batch={status:"compatible",reason:null,documents:p.changes.length};
   }catch(error){batch={status:"blocked",reason:safeReason(error),documents:null};}
 }
 return {...selection,diagnosticOnly:true,deletionAuthorized:false,consistentSnapshot:false,coverage:"TARGETED_ONLY",documentsRead:documents.length,outcomes,batch};
}
