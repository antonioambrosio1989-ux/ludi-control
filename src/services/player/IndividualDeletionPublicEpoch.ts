/** Public invalidation marker: it is not sporting data and is never restored
 * from the archive. Its current version is part of every complete inventory. */
import {encodeIndividualFirestoreFields} from "./IndividualDeletionFirestoreCodec";
import type {readIndividualFirestoreInventory} from "./IndividualDeletionInventoryReader";
type Inventory=Extract<Awaited<ReturnType<typeof readIndividualFirestoreInventory>>,{status:"INVENTORY_LOCAL_COMPLETE"}>;
export const INDIVIDUAL_PUBLIC_EPOCH_ROOT="playerCleanupPublicEpoch";
export const INDIVIDUAL_PUBLIC_EPOCH=INDIVIDUAL_PUBLIC_EPOCH_ROOT+"/global";
export function isIndividualPublicEpochPath(path:string){
 return path.split("/")[0]===INDIVIDUAL_PUBLIC_EPOCH_ROOT;
}
export function individualPublicEpoch(i:Inventory){
 const docs=i.documents.filter(d=>isIndividualPublicEpochPath(d.path));
 if(docs.length!==1||docs[0].path!==INDIVIDUAL_PUBLIC_EPOCH||
 i.collections.some(c=>isIndividualPublicEpochPath(c)&&c!==INDIVIDUAL_PUBLIC_EPOCH_ROOT)||
 i.missingAncestors.some(isIndividualPublicEpochPath))throw Error("E3A_EPOCH_TOPOLOGY");
 const doc=docs[0],{kind,epoch,transition}=doc.data;
 if(Object.keys(doc.data).some(k=>!["kind","epoch","transition"].includes(k))||
 kind!=="cleanup-public-epoch-v1"||typeof epoch!=="number"||!Number.isSafeInteger(epoch)||epoch<1||
 (epoch===1?!(transition===undefined||transition==="bootstrap"):!(transition==="archive"||transition==="restore")))
 throw Error("E3A_EPOCH_SCHEMA");
 return {doc,epoch};
}
export function individualPublicEpochWrite(i:Inventory,transition:"archive"|"restore"){
 const {doc,epoch}=individualPublicEpoch(i);
 if(epoch>=Number.MAX_SAFE_INTEGER)throw Error("E3A_EPOCH_LIMIT");
 return {update:{name:"projects/"+i.scope.projectId+"/databases/"+i.scope.databaseId+"/documents/"+doc.path,
 fields:encodeIndividualFirestoreFields({kind:"cleanup-public-epoch-v1",epoch:epoch+1,transition})},
 currentDocument:{updateTime:doc.updateTime}};
}
