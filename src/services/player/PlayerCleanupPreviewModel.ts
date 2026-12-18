/** Shared client-safe contract: an E10 preview is NEVER an execution permission. */
export const CLEANUP_PREVIEW_MAX_PLAYERS=5;
export type CleanupPreviewSelection={competitionId:string;playerIds:string[]};
type Outcome={playerId:string;status:"compatible"|"blocked";reason:string|null;appearances:number|null;reports:number|null;documents:number|null};
export type CleanupPreviewResult=CleanupPreviewSelection&{
  diagnosticOnly:true;deletionAuthorized:false;consistentSnapshot:false;coverage:"TARGETED_ONLY";
  documentsRead:number;outcomes:Outcome[];
  // Absent for earlier E10/E11 previews or an early shadow-index block.
  inventory?:{scope:"ALL_OBSERVED_ROOTS_AND_KNOWN_GROUPS";observedRoots:number;knownGroups:number;unknownNestedGroupsNotCertified:true};
  batch:{status:"compatible"|"blocked";reason:string|null;documents:number|null};
};
const isRecord=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==="object"&&!Array.isArray(x);
const count=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
const validId=(x:unknown):x is string=>typeof x==="string"&&/^[A-Za-z0-9_-]{1,180}$/.test(x);
export function parseCleanupPreviewSelection(competitionId:unknown,ids:unknown):CleanupPreviewSelection {
 if(!validId(competitionId)||competitionId.length>128||!Array.isArray(ids)||ids.length<1||ids.length>CLEANUP_PREVIEW_MAX_PLAYERS||
   !ids.every(validId)||new Set(ids).size!==ids.length)throw Error("PREVIEW_INVALID_SELECTION");
 return {competitionId,playerIds:[...ids].sort()};
}
const reason=(v:unknown):v is string=>typeof v==="string"&&/^(E4_[A-Z0-9_]+|E7_[A-Z0-9_]+|DELETE_DIAGNOSTIC_[A-Z0-9_]+|PREVIEW_[A-Z0-9_]+)(?::[A-Za-z0-9_-]{1,80})?$/.test(v);
export function parseCleanupPreviewResult(value:unknown,expected:CleanupPreviewSelection):CleanupPreviewResult {
 if(!isRecord(value)||value.competitionId!==expected.competitionId||JSON.stringify(value.playerIds)!==JSON.stringify(expected.playerIds)||
   value.diagnosticOnly!==true||value.deletionAuthorized!==false||value.consistentSnapshot!==false||value.coverage!=="TARGETED_ONLY"||
   !count(value.documentsRead)||!Array.isArray(value.outcomes)||value.outcomes.length!==expected.playerIds.length||!isRecord(value.batch))throw Error("PREVIEW_INVALID_RESULT");
 if(value.inventory!==undefined){
   const inv=value.inventory;
   if(!isRecord(inv)||inv.scope!=="ALL_OBSERVED_ROOTS_AND_KNOWN_GROUPS"||inv.unknownNestedGroupsNotCertified!==true||
     !count(inv.observedRoots)||!count(inv.knownGroups)||inv.knownGroups<1||inv.knownGroups>200||inv.knownGroups<inv.observedRoots)throw Error("PREVIEW_INVALID_RESULT");
 }
 for(let i=0;i<value.outcomes.length;i++){
   const o:unknown=value.outcomes[i];
   if(!isRecord(o)||o.playerId!==expected.playerIds[i])throw Error("PREVIEW_INVALID_RESULT");
   if(o.status==="compatible"){
     if(o.reason!==null||!count(o.appearances)||o.appearances>5||!count(o.reports)||!count(o.documents)||o.documents<1||o.documents>45)throw Error("PREVIEW_INVALID_RESULT");
   }else if(o.status==="blocked"){
     if(!reason(o.reason)||o.appearances!==null||o.reports!==null||o.documents!==null)throw Error("PREVIEW_INVALID_RESULT");
   }else throw Error("PREVIEW_INVALID_RESULT");
 }
 if(value.batch.status==="compatible"){
   if(value.batch.reason!==null||!count(value.batch.documents)||value.batch.documents<1||value.batch.documents>45||value.outcomes.some(o=>o.status!=="compatible"))throw Error("PREVIEW_INVALID_RESULT");
 }else if(value.batch.status==="blocked"){
   if(!reason(value.batch.reason)||value.batch.documents!==null)throw Error("PREVIEW_INVALID_RESULT");
 }else throw Error("PREVIEW_INVALID_RESULT");
 return value as unknown as CleanupPreviewResult;
}
/** E14 UI rejects old compatible results: no silent downgrade of inventory. */
export function parseExpandedCleanupPreviewResult(value:unknown,expected:CleanupPreviewSelection):CleanupPreviewResult{
 const p=parseCleanupPreviewResult(value,expected);
 if(!p.inventory && !(p.batch.status==="blocked"&&p.batch.reason==="PREVIEW_ACTIVE_SHADOW_INDEX"&&
    p.outcomes.every(o=>o.status==="blocked"&&o.reason==="PREVIEW_ACTIVE_SHADOW_INDEX")))throw Error("PREVIEW_INVALID_RESULT");
 return p;
}
export function cleanupPreviewGroupLabel(o:CleanupPreviewResult["outcomes"][number]):string{
 if(o.status!=="compatible")return "";
 if(o.appearances===0&&o.reports===0)return "Gruppo A · Nessuna presenza";
 if((o.reports??0)>0)return "Gruppo B · Conservazione tabellini";
 return "Verifica delle presenze";
}
const labels:Record<string,string>={
 E4_LINEUP_HISTORY_CONTEXT:"Squadra, stagione o lato della convocazione non verificabili.",
 E4_LINEUP_HISTORY_OPEN:"Convocazione relativa a una partita non conclusa.",
 E4_LINEUP_HISTORY_REPORT:"Tabellino definitivo non verificabile.",
 E4_LINEUP_HISTORY_PENDING:"Convocazione non pubblicata o con conferme/modifiche ancora pendenti.",
 E4_LINEUP_HISTORY_KEEPER:"Indicazioni del portiere discordanti.",
 E4_LINEUP_HISTORY_COLLISION:"Identificativo storico già presente.",
 E4_LINEUP_AUDIT_MATCH_UNVERIFIED:"Contesto della modifica alla convocazione non verificabile.",
 E4_LINEUP_AUDIT_MATCH_OPEN:"La modifica riguarda una partita non conclusa.",
 E4_LINEUP_AUDIT_REPORT_UNVERIFIED:"Tabellino definitivo non verificabile: convocazione e presenza non distinguibili con certezza.",
 E4_NOT_ELIGIBLE:"Il profilo non risulta più selezionabile: ripetere l’analisi.",
 E4_ATTENDANCE_AMBIGUOUS:"Presenza nel tabellino non univoca.",
 E4_ROLE_UNVERIFIED:"Ruolo nella partita non verificabile.",
 E4_ROLE_CONFLICT:"Ruolo incoerente con la pagella o la rosa.",
 E4_REPORT_UNKNOWN_REFERENCE:"Il tabellino contiene un riferimento non gestito.",
 E4_DISCIPLINE_UNVERIFIED:"Situazione disciplinare non verificabile.",
 E4_UNSUPPORTED_REFERENCE:"Riferimento non gestito in un’altra raccolta.",
 E7_CHANGE_LIMIT:"Troppi documenti nella selezione: ridurre il gruppo.",
 PREVIEW_ACTIVE_SHADOW_INDEX:"Indice sperimentale presente: eliminazione non verificabile in sicurezza.",
 PREVIEW_INDIVIDUAL_BLOCK:"Almeno un profilo è bloccato: modificare la selezione.",
 PREVIEW_UNCLASSIFIED_BLOCK:"Piano non verificabile: non procedere.",
};
export function cleanupPreviewReasonLabel(code:string|null):string{
 if(!code)return "";
 const [base,collection]=code.split(":");
 return (labels[base]??"Controllo non superato: "+base)+(collection?" ("+collection+")":"");
}
