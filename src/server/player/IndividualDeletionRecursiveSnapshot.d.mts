import type {createIndividualProductionRestReader} from "../../services/player/IndividualDeletionProductionRestReader";
import type {readIndividualFirestoreInventory} from "../../services/player/IndividualDeletionInventoryReader";
import type {decodeIndividualFirestoreDocument} from "../../services/player/IndividualDeletionFirestoreCodec";
type Inventory=Extract<Awaited<ReturnType<typeof readIndividualFirestoreInventory>>,{status:"INVENTORY_LOCAL_COMPLETE"}>;
export function createRecursiveList(token:string,runtime?:boolean):(r:unknown)=>Promise<unknown>;
export function verifyRecursiveSnapshot(opts:{reader:ReturnType<typeof createIndividualProductionRestReader>;list:ReturnType<typeof createRecursiveList>;read:typeof readIndividualFirestoreInventory;decode:typeof decodeIndividualFirestoreDocument;readTime:string;timeoutMs?:number}):Promise<{status:"VERIFIED";inventory:Inventory}|{status:"REVIEW";reason:string}>;
