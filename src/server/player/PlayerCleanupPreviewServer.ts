import type { Firestore } from "firebase-admin/firestore";
import { EXPERIMENTAL_COLLECTION_IDS } from "../../services/player/playerMergeExperimentalManifest";
import { E2_COLLECTIONS } from "../../services/player/PlayerCleanupReadModel";
import { MergeReadMetrics, MergeScanBudget, mergeRestoreQueries, scanMergePages } from "../../services/player/playerMergeCollectionInventory";
import { hasDeletionReference } from "../../services/player/playerDeletionDiagnostic";
import type { CleanupDocument } from "../../services/player/PlayerCleanupArchivePlan";
import { parseCleanupPreviewSelection, type CleanupPreviewResult, type CleanupPreviewSelection } from "../../services/player/PlayerCleanupPreviewModel";
import { buildCleanupSelectionPreview } from "./PlayerCleanupPreviewPlan";

// E11: add source-confirmed namespaces missing from E8/E10. A collection
// group includes root documents as well as nested ones; settings includes
// users/{uid}/settings/preferences, not just settings/general.
// This is still a bounded targeted inventory, not namespace certification.
export const CLEANUP_PREVIEW_EXTRA_ROOTS = [
 "gamesQuizWeeks","gamesPredictionRounds","playerMergeAudits","playerCleanupE7DemoAudits",
 "lineupAdminEdits","lineupMessageSelections","lineupSuggestionPushDeliveries",
 "fantasyPlayerPools","fantasyTeamScores","gamesQuizAttempts","news",
 "liveCenterState","matchPublicationJobs","playerSplitAudits","playerMergeRecoveryAudits",
] as const;
export const CLEANUP_PREVIEW_GROUPS = [
 "versions","questions","backups","playerMergeBackupDocuments","matchBackups",
 "settings","officialMatchweekClosures","withdrawalEffectLedgers","withdrawalWalkoverAwards",
 "withdrawalReviewSnapshots","withdrawalActivationIntents","withdrawalActivationCommits",
 "votes","audit","entries",
] as const;

function blockedByShadowIndex(selection:CleanupPreviewSelection,documentsRead:number):CleanupPreviewResult{
 const reason="PREVIEW_ACTIVE_SHADOW_INDEX";
 return {...selection,diagnosticOnly:true,deletionAuthorized:false,consistentSnapshot:false,coverage:"TARGETED_ONLY",
   documentsRead,outcomes:selection.playerIds.map(playerId=>({playerId,status:"blocked",reason,appearances:null,reports:null,documents:null})),
   batch:{status:"blocked",reason,documents:null}};
}

// E14: exactly the E13 namespace union, bounded and not exhaustive.
export function cleanupPreviewGroupNames(observedRoots:readonly string[]):string[]{
 const groups=[...new Set<string>([...observedRoots,...EXPERIMENTAL_COLLECTION_IDS,...E2_COLLECTIONS,...CLEANUP_PREVIEW_EXTRA_ROOTS,...CLEANUP_PREVIEW_GROUPS])].sort();
 if(groups.length>200)throw Error("PREVIEW_NAMESPACE_LIMIT");
 return groups;
}
export function assertCleanupPreviewRootsStable(before:readonly string[],after:readonly string[]):void{
 if(JSON.stringify([...before].sort())!==JSON.stringify([...after].sort()))throw Error("PREVIEW_ROOTS_CHANGED");
}

/** E14 coverage. Deliberately targeted, bounded, and not an execution snapshot.
 * Full document values stay on the admin server; only aggregate plan outcomes leave it. */
export async function readCleanupSelectionPreview(db:Firestore,selection:CleanupPreviewSelection){
 const verified=parseCleanupPreviewSelection(selection.competitionId,selection.playerIds);
 const metrics=new MergeReadMetrics(),budget=new MergeScanBudget(metrics);
 const shadow=db.doc("playerMergeShadowIndexState/global");
 // Same conservative prerequisite as the E7 archive transaction.
 if((await shadow.get()).exists){budget.check(1);return blockedByShadowIndex(verified,1);}
 budget.check();
 const observedRoots=(await db.listCollections()).map(c=>c.id).sort();
 metrics.collectionDiscoveryCalls++;
 budget.check();
 const groups=cleanupPreviewGroupNames(observedRoots);
 const documents:CleanupDocument[]=[];
 const seen=new Set<string>();
 for(const query of mergeRestoreQueries(db,[],groups)){
   for await(const page of scanMergePages(query,budget)){
     for(const doc of page){
       if(seen.has(doc.ref.path))throw Error("PREVIEW_DUPLICATE_PATH");
       seen.add(doc.ref.path);documents.push({path:doc.ref.path,data:doc.data()});
     }
   }
 }
 budget.check();
 if((await shadow.get()).exists){budget.check(1);return blockedByShadowIndex(verified,documents.length+1);}
 budget.check();
 const afterRoots=(await db.listCollections()).map(c=>c.id).sort();
 metrics.collectionDiscoveryCalls++;
 budget.check();
 assertCleanupPreviewRootsStable(observedRoots,afterRoots);
 const preview=buildCleanupSelectionPreview(documents,verified,hasDeletionReference);
 budget.check();
 const result:CleanupPreviewResult={...preview,inventory:{
   scope:"ALL_OBSERVED_ROOTS_AND_KNOWN_GROUPS",observedRoots:observedRoots.length,knownGroups:groups.length,unknownNestedGroupsNotCertified:true
 }};
 return result;
}
