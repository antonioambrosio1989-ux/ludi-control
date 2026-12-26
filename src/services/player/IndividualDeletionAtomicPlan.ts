import {INDIVIDUAL_SEASON_TOMBSTONE_ROOT,individualSeasonDeletionTombstone,isIndividualSeasonDeletionTombstone} from "./IndividualDeletionTombstone";
/** M04E3A: server-internal atomic write proposal, never a writer.
 * A trusted, fenced, complete inventory and server-derived evidence are
 * prerequisites. Do not accept inventories, evidence or tickets from clients.
 * New archives and exactly verified, retired legacy ledgers are excluded
 * from sporting data. All versions remain bound in the full inventory.
 */
import {createHash} from "node:crypto";
import {prepareIndividualDeletionLocal,proposeIndividualDeletionCommitLocal,prepareIndividualRestoreLocal,proposeIndividualRestoreCommitLocal,summarizeIndividualArchiveLocal,type IndividualDeletionArchiveLocal} from "./IndividualDeletionArchiveProtocol";
import {encodeIndividualFirestoreFields,fingerprintIndividualFirestoreInventory,projectIndividualFirestoreChanges,M04E2A_NATIVE_TAG} from "./IndividualDeletionFirestoreCodec";
import {individualPublicEpoch,individualPublicEpochWrite,INDIVIDUAL_PUBLIC_EPOCH} from "./IndividualDeletionPublicEpoch";
import {individualLegacyLedgerPaths} from "./IndividualDeletionLegacyLedger";
import {M04D4_REQUIRED_COLLECTIONS} from "./IndividualDeletionUnifiedPlan";
import type {readIndividualFirestoreInventory} from "./IndividualDeletionInventoryReader";
import type {DeletionRegistryInventory} from "./IndividualDeletionRegistryPlan";
import type {OperationalSnapshot} from "./IndividualDeletionOperationalPlan";
import type {IndividualDeletionEvidence,DeletionMode} from "./IndividualPlayerDeletionPolicy";

type Inventory=Extract<Awaited<ReturnType<typeof readIndividualFirestoreInventory>>,{status:"INVENTORY_LOCAL_COMPLETE"}>;
type Data=Record<string,unknown>;
type DeleteIntent=Extract<ReturnType<typeof prepareIndividualDeletionLocal>,{status:"PREPARED_LOCAL"}>["intent"];
type RestoreIntent=Extract<ReturnType<typeof prepareIndividualRestoreLocal>,{status:"RESTORE_PREPARED_LOCAL"}>["intent"];
type TicketContent={schema:"M04E3A";inventoryFingerprint:string;kind:"delete";intent:DeleteIntent}|{schema:"M04E3A";inventoryFingerprint:string;kind:"restore";intent:RestoreIntent};
type Ticket=TicketContent&{digest:string};
type Confirmation={actorId:string;confirmation:string;digest:string;nowMs:number};
export const M04E3A_ARCHIVE_COLLECTION="individualPlayerDeletionArchives";
const archiveRoot=M04E3A_ARCHIVE_COLLECTION;
const roots=["players","playerPrivateProfiles","seasons","seasonPlayers","finalStagePlayers","historicalPlayerSeasonStats","seasonPlayerKeys","playerIdentityKeys","teamEntries","withdrawalRegistrations"] as const;
const noWrite={productionWriteAuthorized:false,deletionAuthorized:false,restoreAuthorized:false,internalOnly:true,requiresWriteFence:true,requiresTrustedReader:true,requiresAuthenticatedAdmin:true} as const;
function need(v:unknown,code:string):asserts v{if(!v)throw Error(code);}
const plain=(v:unknown):v is Data=>!!v&&typeof v==="object"&&!Array.isArray(v)&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null);
function stable(v:unknown,depth=0):string{
 need(depth<100,"E3A_SCHEMA");
 if(v===null||typeof v==="string"||typeof v==="boolean")return JSON.stringify(v);
 if(typeof v==="number"){need(Number.isFinite(v)&&!Object.is(v,-0),"E3A_SCHEMA");return JSON.stringify(v);}
 if(Array.isArray(v)){need(Object.keys(v).length===v.length,"E3A_SCHEMA");return "["+v.map(x=>stable(x,depth+1)).join(",")+"]";}
 need(plain(v),"E3A_SCHEMA");return "{"+Object.keys(v).sort().map(k=>JSON.stringify(k)+":"+stable(v[k],depth+1)).join(",")+"}";
}
const hash=(v:unknown)=>createHash("sha256").update(stable(v)).digest("hex");
const copy=<T>(v:T):T=>JSON.parse(stable(v)) as T;
const uuid=(x:unknown):x is string=>typeof x==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x);
const bytes=(s:string)=>Buffer.byteLength(s,"utf8");
const MAX_ARCHIVE_BYTES=400*1024,MAX_REQUEST_BYTES=6*1024*1024,MAX_WRITES=400;
const fail=(e:unknown)=>({status:"REVIEW" as const,reason:e instanceof Error&&/^E[123][A-Z]?_[A-Z0-9_]+$/.test(e.message)?e.message:"E3A_REVIEW",writes:[],...noWrite});
function packArchive(a:IndividualDeletionArchiveLocal){
 need(uuid(a.id)&&summarizeIndividualArchiveLocal(a,a.competitionId).status==="ARCHIVE_SUMMARY_LOCAL","E3A_ARCHIVE");
 const payload=stable(a);need(bytes(payload)<=MAX_ARCHIVE_BYTES,"E3A_ARCHIVE_LIMIT");
 return {schema:"M04E3A-ARCHIVE",archiveId:a.id,competitionId:a.competitionId,checksum:a.checksum,payload};
}
function unpackArchive(path:string,data:Data){
 need(path.split("/").length===2&&uuid(path.split("/")[1])&&Object.keys(data).length===5&&data.schema==="M04E3A-ARCHIVE"&&typeof data.payload==="string"&&bytes(data.payload)<=MAX_ARCHIVE_BYTES,"E3A_ARCHIVE");
 const a=JSON.parse(data.payload) as IndividualDeletionArchiveLocal;
 need(a&&packArchive(a).payload===data.payload&&data.archiveId===a.id&&data.competitionId===a.competitionId&&data.checksum===a.checksum&&path===archiveRoot+"/"+a.id,"E3A_ARCHIVE");
 return a;
}
function partition(i:Inventory){
 need(i.status==="INVENTORY_LOCAL_COMPLETE"&&i.productionWriteAuthorized===false&&i.transportVerificationRequired===true,"E3A_INVENTORY");
 const fp=fingerprintIndividualFirestoreInventory(i.scope,i.documents);
 need(fp===i.documentsFingerprint,"E3A_INVENTORY");
 const collections=[...i.collections].sort(),missing=[...i.missingAncestors].sort();
 need(new Set(collections).size===collections.length&&new Set(missing).size===missing.length,"E3A_INVENTORY");
 const inv=createHash("sha256").update(JSON.stringify({scope:i.scope,documentsFingerprint:fp,missing,collections})).digest("hex");
 need(inv===i.inventoryFingerprint,"E3A_INVENTORY");
 const cs=new Set(collections),ms=new Set(missing),paths=new Set(i.documents.map(d=>d.path));
 for(const p of missing)need(!paths.has(p)&&cs.has(p.slice(0,p.lastIndexOf("/")))&&collections.some(c=>c.startsWith(p+"/")),"E3A_TOPOLOGY");
 for(const c of collections){
  const n=c.split("/");need(n.length%2===1&&n.every(Boolean),"E3A_TOPOLOGY");
  if(n.length>1){const p=n.slice(0,-1).join("/");need(paths.has(p)||ms.has(p),"E3A_TOPOLOGY");}
  if(n[0]===archiveRoot)need(n.length===1,"E3A_ARCHIVE");
 }
 for(const p of missing)need(!p.startsWith(archiveRoot+"/"),"E3A_ARCHIVE");
 const legacy=individualLegacyLedgerPaths(i);
 individualPublicEpoch(i);
 const registry=Object.fromEntries(roots.map(k=>[k,[]])) as unknown as { [K in keyof DeletionRegistryInventory]: DeletionRegistryInventory[K][number][] };
 const documents:OperationalSnapshot["documents"][number][]=[];
 const archives=new Map<string,IndividualDeletionArchiveLocal>();
 const sports:Inventory["documents"][number][]=[];
 for(const d of i.documents){
  need(cs.has(d.path.slice(0,d.path.lastIndexOf("/")))&&d.updateTime<=i.readTime,"E3A_TOPOLOGY");
  const [root,id,sub]=d.path.split("/");
  if(root===archiveRoot){const a=unpackArchive(d.path,d.data);archives.set(a.id,a);continue;}
  if(legacy.has(d.path)||d.path===INDIVIDUAL_PUBLIC_EPOCH)continue;
  sports.push(d);
  const a=d.path.split("/");
  if(a.length===2&&roots.includes(root as typeof roots[number])&&root!=="teamEntries"&&root!=="withdrawalRegistrations"){
   registry[root as typeof roots[number]].push({id,data:d.data});
  }else if(a.length===4&&root==="seasons"&&(sub==="teamEntries"||sub==="withdrawalRegistrations")){
   registry[sub].push({id:d.path,data:d.data});
  }else documents.push({path:d.path,data:d.data});
 }
 // Opaque binary values cannot be scanned for references; conservatively
 // fail closed until the semantics of those collections are classified.
 const hasBytes=(v:unknown):boolean=>Array.isArray(v)?v.some(hasBytes):plain(v)&&(v[M04E2A_NATIVE_TAG]==="bytes"||Object.values(v).some(hasBytes));
 const actualOpaque=i.documents.filter(d=>hasBytes(d.data)).map(d=>d.path).sort();
 need(JSON.stringify(actualOpaque)===JSON.stringify([...i.opaquePaths].sort())&&actualOpaque.every(p=>legacy.has(p)),"E3A_OPAQUE_REFERENCE");
 // Scope markers are durable archive records, never free-standing claims.
 for(const c of collections)if(c.startsWith(INDIVIDUAL_SEASON_TOMBSTONE_ROOT+"/"))throw Error("E3A_SEASON_MARKER");
 for(const d of i.documents.filter(x=>x.path.startsWith(INDIVIDUAL_SEASON_TOMBSTONE_ROOT+"/"))){
  need(isIndividualSeasonDeletionTombstone(d.path,d.data),"E3A_SEASON_MARKER");
  const a=archives.get(d.data.archiveId);
  need(a&&a.classification==="B2"&&a.status==="ARCHIVED"&&a.playerId===d.data.playerId&&a.competitionId===d.data.competitionId&&a.seasonId===d.data.seasonId,"E3A_SEASON_MARKER");
 }
 for(const a of archives.values()){
  if(a.classification!=="B2")continue;
  need(a.seasonId,"E3A_SEASON_MARKER");
  const marker=individualSeasonDeletionTombstone(a.playerId,a.competitionId,a.seasonId,a.id);
  const existing=i.documents.find(d=>d.path===marker.path);
  if(a.status==="ARCHIVED")need(existing&&isIndividualSeasonDeletionTombstone(existing.path,existing.data)&&existing.data.archiveId===a.id,"E3A_SEASON_MARKER");
  else need(!existing||existing.data.archiveId!==a.id,"E3A_SEASON_MARKER");
 }
 const snapshot:OperationalSnapshot={documents,coveredCollections:[...M04D4_REQUIRED_COLLECTIONS],completeWithinKnownCollections:true,unresolved:[]};
 return {registry,snapshot,archives,sports,fp:fingerprintIndividualFirestoreInventory(i.scope,sports),inv};
}
function ticket(body:TicketContent):Ticket{return copy({...body,digest:hash(body)});}
function validate(t:Ticket,c:Confirmation,kind:"delete"|"restore"){
 const {digest,...body}=t;
 need(t.schema==="M04E3A"&&t.kind===kind&&digest===hash(body)&&c.digest===digest,"E3A_TICKET");
 return {actorId:c.actorId,confirmation:c.confirmation,nowMs:c.nowMs,digest:t.intent.digest};
}
export function prepareIndividualAtomicDeletionLocal(i:Inventory,evidence:IndividualDeletionEvidence,mode:DeletionMode,actorId:string,nowMs:number){
 try{
  const p=partition(i),r=prepareIndividualDeletionLocal({registry:p.registry,snapshot:p.snapshot,evidence,mode},actorId,nowMs);
  if(r.status!=="PREPARED_LOCAL")return fail(Error(r.reason));
  return {status:"ATOMIC_DELETE_PREPARED_LOCAL" as const,ticket:ticket({schema:"M04E3A",kind:"delete",inventoryFingerprint:p.inv,intent:r.intent}),...noWrite};
 }catch(e){return fail(e);}
}
function buildWrites(i:Inventory,p:ReturnType<typeof partition>,a:IndividualDeletionArchiveLocal,changes:Parameters<typeof projectIndividualFirestoreChanges>[2],kind:"archive"|"restore"){
 const typed=projectIndividualFirestoreChanges(i.scope,p.sports,changes,kind,p.fp);
 need(typed.status==="TYPED_PLAN_LOCAL",typed.status==="REVIEW"?typed.reason:"E3A_PLAN");
 const name="projects/"+i.scope.projectId+"/databases/"+i.scope.databaseId+"/documents/"+archiveRoot+"/"+a.id;
 const existing=i.documents.find(d=>d.path===archiveRoot+"/"+a.id);
 need(kind==="archive"?!existing:!!existing,"E3A_ARCHIVE_CONFLICT");
 const archiveWrite={update:{name,fields:encodeIndividualFirestoreFields(packArchive(a))},currentDocument:existing?{updateTime:existing.updateTime}:{exists:false}};
 const writes=[...typed.writes,individualPublicEpochWrite(i,kind),archiveWrite];
 need(writes.length<=MAX_WRITES&&bytes(stable(writes))<=MAX_REQUEST_BYTES,"E3A_BATCH_LIMIT");
 return {status:"ATOMIC_WRITE_PLAN_LOCAL" as const,kind,archiveId:a.id,archiveStatus:a.status,inventoryFingerprint:p.inv,writes:copy(writes),requiresAtomicCommit:true as const,...noWrite};
}
export function proposeIndividualAtomicDeletionLocal(i:Inventory,evidence:IndividualDeletionEvidence,mode:DeletionMode,t:Ticket,c:Confirmation){
 try{
  need(t.kind==="delete","E3A_TICKET");const confirmation=validate(t,c,"delete"),p=partition(i),existing=p.archives.get(t.intent.id)??null;
  if(!existing)need(p.inv===t.inventoryFingerprint,"E3A_STALE_VERSION");
  const r=proposeIndividualDeletionCommitLocal({registry:p.registry,snapshot:p.snapshot,evidence,mode},t.intent,confirmation,existing);
  if(r.status==="ALREADY_COMMITTED_LOCAL")return {status:r.status,archiveId:r.archiveId,archiveStatus:r.archiveStatus,writes:[],...noWrite};
  if(r.status!=="COMMIT_PLAN_LOCAL")return fail(Error(r.reason));
  return buildWrites(i,p,r.archive,r.changes,"archive");
 }catch(e){return fail(e);}
}
export function prepareIndividualAtomicRestoreLocal(i:Inventory,archiveId:string,competitionId:string,actorId:string,nowMs:number){
 try{
  const p=partition(i),a=p.archives.get(archiveId);
  need(a,"E3A_ARCHIVE");
  const r=prepareIndividualRestoreLocal({registry:p.registry,snapshot:p.snapshot},a,competitionId,actorId,nowMs);
  if(r.status!=="RESTORE_PREPARED_LOCAL")return fail(Error(r.reason));
  return {status:"ATOMIC_RESTORE_PREPARED_LOCAL" as const,ticket:ticket({schema:"M04E3A",kind:"restore",inventoryFingerprint:p.inv,intent:r.intent}),...noWrite};
 }catch(e){return fail(e);}
}
export function proposeIndividualAtomicRestoreLocal(i:Inventory,t:Ticket,c:Confirmation){
 try{
  need(t.kind==="restore","E3A_TICKET");const confirmation=validate(t,c,"restore"),p=partition(i),a=p.archives.get(t.intent.archiveId);need(a,"E3A_ARCHIVE");
  if(a.status!=="RESTORED")need(p.inv===t.inventoryFingerprint,"E3A_STALE_VERSION");
  const r=proposeIndividualRestoreCommitLocal({registry:p.registry,snapshot:p.snapshot},a,t.intent,confirmation);
  if(r.status==="ALREADY_RESTORED_LOCAL")return {status:r.status,archiveId:r.archiveId,writes:[],...noWrite};
  if(r.status!=="RESTORE_COMMIT_PLAN_LOCAL")return fail(Error(r.reason));
  return buildWrites(i,p,r.archive,r.changes,"restore");
 }catch(e){return fail(e);}
}
