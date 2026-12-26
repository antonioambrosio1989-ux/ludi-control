/** M04E4B: snapshot projection for the existing exclusive mutex.
 * TEST ONLY. The mutex is not proof that privileged writers cooperate.
 * Exclude exactly the owned mutex, never an entire namespace or another lock.
 */
import {createHash} from "node:crypto";
import {fingerprintIndividualFirestoreInventory,M04E2A_NATIVE_TAG} from "./IndividualDeletionFirestoreCodec";
import type {readIndividualFirestoreInventory} from "./IndividualDeletionInventoryReader";

type Inventory=Extract<Awaited<ReturnType<typeof readIndividualFirestoreInventory>>,{status:"INVENTORY_LOCAL_COMPLETE"}>;
export const INDIVIDUAL_EMULATOR_MUTEX="playerMergeLocks/global";
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
function need(v:unknown,code:string):asserts v{if(!v)throw Error(code);}
function digest(i:Inventory,documentsFingerprint:string){
 return createHash("sha256").update(JSON.stringify({scope:i.scope,documentsFingerprint,missing:[...i.missingAncestors].sort(),collections:[...i.collections].sort()})).digest("hex");
}
export type IndividualEmulatorFence={inventory:Inventory;token:string;action:"archive"|"restore"};
export function projectIndividualEmulatorFence(f:IndividualEmulatorFence){
 const i=f.inventory,e=process.env;
 need(e.NODE_ENV==="test"&&e.LUDI_M04E4B_ISOLATED==="1"&&e.LUDI_M04E3B_ISOLATED==="1"&&e.LUDI_M04E2B2_ISOLATED==="1"&&e.FIRESTORE_EMULATOR_HOST==="127.0.0.1:18780"&&e.GCLOUD_PROJECT==="demo-ludi-individual-m04e2b2"&&e.GOOGLE_CLOUD_PROJECT===e.GCLOUD_PROJECT&&e.FIREBASE_ADMIN_PROJECT_ID===e.GCLOUD_PROJECT&&e.NEXT_PUBLIC_FIREBASE_PROJECT_ID===e.GCLOUD_PROJECT&&!e.VERCEL&&!e.VERCEL_ENV&&!e.CLOUD_RUN_JOB&&!e.K_SERVICE&&!e.GOOGLE_APPLICATION_CREDENTIALS&&!e.FIREBASE_AUTH_EMULATOR_HOST,"E4B_EMULATOR_ONLY");
 return projectIndividualCooperativeFence(f,{projectId:e.GCLOUD_PROJECT!,databaseId:"(default)"});
}
// Pure projection of a verified full inventory; does not acquire or authorize a lock.
export function projectIndividualCooperativeFence(f:IndividualEmulatorFence,scope:{projectId:string;databaseId:string}){
 const i=f.inventory;
 need(i.status==="INVENTORY_LOCAL_COMPLETE"&&i.productionWriteAuthorized===false&&i.transportVerificationRequired===true&&i.scope.projectId===scope.projectId&&i.scope.databaseId===scope.databaseId,"E4B_SCOPE");
 need(uuid.test(f.token)&&(f.action==="archive"||f.action==="restore"),"E4B_OWNER");
 const fp=fingerprintIndividualFirestoreInventory(i.scope,i.documents);
 need(fp===i.documentsFingerprint&&digest(i,fp)===i.inventoryFingerprint,"E4B_SNAPSHOT");
 need(i.collections.filter(c=>c==="playerMergeLocks").length===1&&!i.collections.some(c=>c.startsWith("playerMergeLocks/"))&&!i.missingAncestors.some(c=>c.startsWith("playerMergeLocks/"))&&!i.opaquePaths.some(c=>c.startsWith("playerMergeLocks/")),"E4B_TOPOLOGY");
 const locks=i.documents.filter(d=>d.path.startsWith("playerMergeLocks/"));
 need(locks.length===1&&locks[0].path===INDIVIDUAL_EMULATOR_MUTEX,"E4B_OWNER");
 const lock=locks[0],d=lock.data,at=d.acquiredAt as Record<string,unknown>|undefined;
 need(Object.keys(d).length===3&&d.token===f.token&&d.action===f.action&&at?.[M04E2A_NATIVE_TAG]==="timestamp"&&typeof at.value==="string"&&at.value<=i.readTime&&lock.updateTime<=i.readTime,"E4B_OWNER");
 // Do not allow the projection to conceal other active blockers.
 need(!i.documents.some(d=>d.path.startsWith("playerMergeAutomationLocks/")||d.path==="historicalArchiveLocks/global"||d.path.startsWith("matchPublicationLocks/")||d.path.startsWith("gamesQuizGenerationLocks/")||
  (d.path.startsWith("matchPublicationJobs/")&&["pending","running","failed"].includes(String(d.data.status)))||
  (d.path.startsWith("liveCenterState/")&&d.data.active===true)||
  ((d.path.startsWith("matches/")||d.path.startsWith("finalStageMatches/"))&&d.data.status==="live")),"E4B_BLOCKER");
 const documents=i.documents.filter(d=>d.path!==INDIVIDUAL_EMULATOR_MUTEX),collections=i.collections.filter(c=>c!=="playerMergeLocks");
 const documentsFingerprint=fingerprintIndividualFirestoreInventory(i.scope,documents);
 const projected={...i,documents,collections,documentsFingerprint};
 return {inventory:{...projected,inventoryFingerprint:digest(projected,documentsFingerprint)},lockVersion:lock.updateTime};
}
