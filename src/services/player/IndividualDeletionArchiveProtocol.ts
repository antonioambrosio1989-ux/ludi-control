/** M04E1 - local, server-internal protocol; NO database, endpoint or authorization.
 * Caller must later build the inventory under a real write fence, authenticate
 * the administrator, and persist the archive + mutations atomically.
 * The objects here are NOT client requests; plans/archives contain private data.
 */
import {createHash,randomUUID} from "node:crypto";
import {planIndividualDeletionUnified,M04D4_REQUIRED_COLLECTIONS} from "./IndividualDeletionUnifiedPlan";
import type {IndividualDeletionEvidence,DeletionMode} from "./IndividualPlayerDeletionPolicy";
import {individualDeletionTombstone,individualSeasonDeletionTombstone,isIndividualDeletionMarker,isIndividualDeletionMarkerPath} from "./IndividualDeletionTombstone";
import type {DeletionRegistryInventory} from "./IndividualDeletionRegistryPlan";
import type {OperationalSnapshot} from "./IndividualDeletionOperationalPlan";

type Data=Readonly<Record<string,unknown>>;
type Doc={path:string;data:Data};
type Inventory={registry:DeletionRegistryInventory;snapshot:OperationalSnapshot};
type Inputs=Inventory&{evidence:IndividualDeletionEvidence;mode:DeletionMode};
type Change={path:string;before:Data|null;after:Data|null};
type Classification="B1"|"B2"|"B3";
const ttl=10*60*1000;
const noWrite={productionWriteAuthorized:false,deletionAuthorized:false,restoreAuthorized:false,internalOnly:true} as const;
function need(v:unknown,reason:string):asserts v{if(!v)throw Error(reason);}
const plain=(v:unknown):v is Data=>!!v&&typeof v==="object"&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null);
const ident=(v:unknown):v is string=>typeof v==="string"&&v.length>0&&v===v.trim()&&v.length<=256&&!v.includes("/")&&v!=="."&&v!=="..";
const pathOk=(v:unknown):v is string=>typeof v==="string"&&v.split("/").length%2===0&&v.split("/").every(ident);
const clock=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
const hashOk=(v:unknown)=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
function stable(v:unknown,depth=0):string{
  need(depth<100,"E1_UNSUPPORTED_PAYLOAD");
  if(v===null||typeof v==="string"||typeof v==="boolean")return JSON.stringify(v);
  if(typeof v==="number"){need(Number.isFinite(v)&&!Object.is(v,-0),"E1_UNSUPPORTED_PAYLOAD");return JSON.stringify(v);}
  if(Array.isArray(v)){
    need(Object.keys(v).length===v.length&&Array.from({length:v.length},(_,i)=>Object.hasOwn(v,i)).every(Boolean),"E1_UNSUPPORTED_PAYLOAD");
    return "["+v.map(x=>stable(x,depth+1)).join(",")+"]";
  }
  need(plain(v)&&Object.getOwnPropertySymbols(v).length===0,"E1_UNSUPPORTED_PAYLOAD");
  return "{"+Object.keys(v).sort().map(k=>JSON.stringify(k)+":"+stable(v[k],depth+1)).join(",")+"}";
}
const hash=(v:unknown)=>createHash("sha256").update(stable(v)).digest("hex");
const copy=<T>(v:T):T=>JSON.parse(stable(v)) as T;
const equal=(a:unknown,b:unknown)=>stable(a)===stable(b);
const err=(e:unknown)=>e instanceof Error&&/^E1_[A-Z_]+$/.test(e.message)?e.message:"E1_REVIEW";
const roots=["players","playerPrivateProfiles","seasons","seasonPlayers","finalStagePlayers","historicalPlayerSeasonStats","seasonPlayerKeys","playerIdentityKeys","teamEntries","withdrawalRegistrations"] as const;
function documents(i:Inventory):Doc[]{
  const s=i.snapshot;
  need(s.completeWithinKnownCollections===true&&Array.isArray(s.unresolved)&&s.unresolved.length===0&&
    Array.isArray(s.coveredCollections)&&M04D4_REQUIRED_COLLECTIONS.every(k=>s.coveredCollections.includes(k))&&Array.isArray(s.documents),"E1_INVENTORY");
  need(plain(i.registry)&&Object.keys(i.registry).length===roots.length&&roots.every(k=>Array.isArray(i.registry[k])),"E1_INVENTORY");
  const map=new Map<string,Data>();
  const add=(path:string,data:Data)=>{need(pathOk(path)&&plain(data)&&!map.has(path),"E1_DUPLICATE_OR_INVALID");map.set(path,data);};
  for(const root of roots)for(const r of i.registry[root]){
    if(root==="teamEntries"||root==="withdrawalRegistrations"){
      const a=r.id.split("/");need(a.length===4&&a[0]==="seasons"&&a[2]===root,"E1_INVENTORY");add(r.id,r.data);
    }else{need(ident(r.id),"E1_INVENTORY");add(root+"/"+r.id,r.data);}
  }
  for(const r of s.documents)add(r.path,r.data);
  return [...map].map(([path,data])=>({path,data})).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
}
function inventoryDigest(i:Inventory,docs=documents(i)){
  return hash({schema:"M04E1-INVENTORY",documents:docs,coverage:[...new Set(i.snapshot.coveredCollections)].sort()});
}
function applyLocally(docs:Doc[],changes:readonly Change[]):Doc[]{
  const map=new Map(docs.map(d=>[d.path,d.data]));
  const seen=new Set<string>();
  for(const c of changes){
    need(pathOk(c.path)&&!seen.has(c.path)&&(c.before===null||plain(c.before))&&(c.after===null||plain(c.after))&&!equal(c.before,c.after),"E1_CHANGE");
    need(equal(map.get(c.path)??null,c.before),"E1_STALE_DOCUMENT");
    seen.add(c.path);if(c.after===null)map.delete(c.path);else map.set(c.path,c.after);
  }
  return [...map].map(([path,data])=>({path,data})).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
}
function planned(i:Inputs,now:number,archiveId:string){
  need(clock(now)&&ident(i.evidence.playerId)&&ident(i.evidence.competitionId),"E1_CONTEXT");
  // Use fresh server time to reevaluate time-sensitive protections.
  const snapshot={...i.snapshot,observedAtMs:now};
  const p=planIndividualDeletionUnified(i.evidence,i.mode,i.registry,snapshot);
  need(p.status==="PLAN_READY_LOCAL"&&p.digest&&["B1","B2","B3"].includes(String(p.classification))&&p.changes.length>0,"E1_PLAN_REVIEW");
  const classification=p.classification as Classification;
  const changes:Change[]=[...p.changes];
  const marker=individualDeletionTombstone(i.evidence.playerId,i.evidence.competitionId,archiveId);
  const profilePath="players/"+i.evidence.playerId;
  need(!documents(i).some(d=>d.path===marker.path||d.path.startsWith(marker.path+"/")),"E1_TOMBSTONE");
  need(changes.some(c=>c.path===profilePath&&c.after===null)===(classification!=="B2"),"E1_TOMBSTONE");
  if(classification==="B2"){
    need(i.evidence.currentSeasonId,"E1_TOMBSTONE");
    const scoped=individualSeasonDeletionTombstone(i.evidence.playerId,i.evidence.competitionId,i.evidence.currentSeasonId,archiveId);
    need(!documents(i).some(d=>d.path===scoped.path||d.path.startsWith(scoped.path+"/")),"E1_TOMBSTONE");
    changes.push(scoped);
  }else changes.push(marker);
  const plan={classification,changes,retained:p.retained,reports:p.reports,warnings:p.warnings};
  return {p,plan,fingerprint:hash({schema:"M04E1-PLAN",evidence:i.evidence,mode:i.mode,plan})};
}
type IntentContent={schema:"M04E1-DELETE";id:string;actorId:string;playerId:string;playerName:string;competitionId:string;seasonId:string|null;mode:DeletionMode;
  createdAtMs:number;expiresAtMs:number;inventoryHash:string;planHash:string;originalPlanHash:string;classification:Classification;documentCount:number};
type DeleteIntent=IntentContent&{digest:string};
type ArchiveContent={schema:"M04E1-ARCHIVE";id:string;intentId:string;intentDigest:string;actorId:string;competitionId:string;playerId:string;playerName:string;seasonId:string|null;
  mode:DeletionMode;classification:Classification;createdAtMs:number;beforeInventoryHash:string;afterInventoryHash:string;planHash:string;
  changes:Change[];status:"ARCHIVED"|"RESTORED";revision:1|2;restore:null|{intentId:string;intentDigest:string;actorId:string;restoredAtMs:number}};
export type IndividualDeletionArchiveLocal=ArchiveContent&{checksum:string};
type RestoreContent={schema:"M04E1-RESTORE";id:string;archiveId:string;archiveChecksum:string;competitionId:string;actorId:string;createdAtMs:number;expiresAtMs:number;inventoryHash:string};
type RestoreIntent=RestoreContent&{digest:string};
type Confirmation={actorId:string;digest:string;confirmation:string;nowMs:number};
function validateIntent<T extends {digest:string;actorId:string;createdAtMs:number;expiresAtMs:number}>(intent:T,c:Confirmation,word:string,allowExpired=false){
  const {digest,...body}=intent;
  need(ident(c.actorId)&&c.actorId===intent.actorId&&hashOk(digest)&&hash(body)===digest&&c.digest===digest&&c.confirmation===word,"E1_CONFIRMATION");
  need(clock(c.nowMs)&&clock(intent.createdAtMs)&&intent.expiresAtMs===intent.createdAtMs+ttl&&c.nowMs>=intent.createdAtMs&&(allowExpired||c.nowMs<intent.expiresAtMs),"E1_EXPIRED");
}
function verifyArchive(a:IndividualDeletionArchiveLocal){
  const {checksum,...body}=a;
  need(a.schema==="M04E1-ARCHIVE"&&hashOk(checksum)&&hash(body)===checksum&&ident(a.id)&&ident(a.intentId)&&ident(a.actorId)&&ident(a.competitionId)&&ident(a.playerId)&&typeof a.playerName==="string"&&a.playerName.trim().length>0&&
    hashOk(a.intentDigest)&&hashOk(a.beforeInventoryHash)&&hashOk(a.afterInventoryHash)&&hashOk(a.planHash)&&clock(a.createdAtMs)&&
    ["B1","B2","B3"].includes(a.classification)&&Array.isArray(a.changes)&&a.changes.length>0&&new Set(a.changes.map(c=>c.path)).size===a.changes.length&&
    a.changes.every(c=>pathOk(c.path)&&(plain(c.before)||c.before===null&&isIndividualDeletionMarker(c.path,c.after))&&(c.after===null||plain(c.after))&&!equal(c.before,c.after))&&
    (a.status==="ARCHIVED"&&a.revision===1&&a.restore===null||a.status==="RESTORED"&&a.revision===2&&!!a.restore&&ident(a.restore.intentId)&&hashOk(a.restore.intentDigest)&&ident(a.restore.actorId)&&clock(a.restore.restoredAtMs)&&a.restore.restoredAtMs>=a.createdAtMs),"E1_ARCHIVE_INTEGRITY");
  const marker=a.classification==="B2"&&a.seasonId?individualSeasonDeletionTombstone(a.playerId,a.competitionId,a.seasonId,a.id):individualDeletionTombstone(a.playerId,a.competitionId,a.id);
  need(a.classification!=="B2"||!!a.seasonId,"E1_TOMBSTONE");
  const markerChanges=a.changes.filter(c=>isIndividualDeletionMarkerPath(c.path));
  need(markerChanges.length===1&&equal(markerChanges[0],marker),"E1_TOMBSTONE");
  need(a.changes.some(c=>c.path==="players/"+a.playerId&&c.after===null)===(a.classification!=="B2"),"E1_TOMBSTONE");
}
function seal(a:ArchiveContent):IndividualDeletionArchiveLocal{return copy({...a,checksum:hash(a)});}
const fail=(e:unknown)=>({status:"REVIEW" as const,reason:err(e),...noWrite});
/** Store this intent privately; return only safe summary fields via future API. */
export function prepareIndividualDeletionLocal(i:Inputs,actorId:string,nowMs:number){
  try{
    need(ident(actorId)&&clock(nowMs)&&Number.isSafeInteger(nowMs+ttl),"E1_CONTEXT");
    const id=randomUUID(),inv=inventoryDigest(i),{p,plan,fingerprint}=planned(i,nowMs,id);
    const body:IntentContent={schema:"M04E1-DELETE",id,actorId,playerId:i.evidence.playerId,playerName:i.evidence.profile!.name,competitionId:i.evidence.competitionId,seasonId:i.evidence.currentSeasonId,
      mode:i.mode,createdAtMs:nowMs,expiresAtMs:nowMs+ttl,inventoryHash:inv,planHash:fingerprint,originalPlanHash:p.digest!,classification:plan.classification,documentCount:plan.changes.length};
    return {status:"PREPARED_LOCAL" as const,intent:copy({...body,digest:hash(body)}),...noWrite};
  }catch(e){return fail(e);}
}
/** Propose atomic writes; existing archive MUST be read by deterministic ID within the future transaction. */
export function proposeIndividualDeletionCommitLocal(i:Inputs,intent:DeleteIntent,confirmation:Confirmation,existing:IndividualDeletionArchiveLocal|null){
  try{
    need(intent.schema==="M04E1-DELETE","E1_CONTEXT");
    validateIntent(intent,confirmation,"ELIMINA",existing!==null);
    need(i.evidence.playerId===intent.playerId&&i.evidence.competitionId===intent.competitionId&&i.evidence.currentSeasonId===intent.seasonId&&i.mode===intent.mode,"E1_SCOPE");
    if(existing!==null){
      verifyArchive(existing);need(existing.id===intent.id&&existing.intentId===intent.id&&existing.intentDigest===intent.digest&&existing.actorId===intent.actorId&&existing.competitionId===intent.competitionId&&existing.playerId===intent.playerId,"E1_ARCHIVE_CONFLICT");
      return {status:"ALREADY_COMMITTED_LOCAL" as const,archiveId:existing.id,archiveStatus:existing.status,changes:[],...noWrite};
    }
    const docs=documents(i);
    need(inventoryDigest(i,docs)===intent.inventoryHash,"E1_STALE_INVENTORY");
    const {plan,fingerprint}=planned(i,confirmation.nowMs,intent.id);
    need(fingerprint===intent.planHash&&plan.classification===intent.classification&&plan.changes.length===intent.documentCount,"E1_STALE_PLAN");
    const next=applyLocally(docs,plan.changes);
    const archive=seal({schema:"M04E1-ARCHIVE",id:intent.id,intentId:intent.id,intentDigest:intent.digest,actorId:intent.actorId,competitionId:intent.competitionId,playerId:intent.playerId,playerName:intent.playerName,
      seasonId:intent.seasonId,mode:intent.mode,classification:intent.classification,createdAtMs:confirmation.nowMs,beforeInventoryHash:intent.inventoryHash,afterInventoryHash:inventoryDigest(i,next),planHash:intent.planHash,
      changes:plan.changes,status:"ARCHIVED",revision:1,restore:null});
    return {status:"COMMIT_PLAN_LOCAL" as const,archive,changes:copy(plan.changes),createArchiveOnlyIfAbsent:true as const,requiresAtomicCommit:true as const,...noWrite};
  }catch(e){return fail(e);}
}
/** Conservative full-inventory guard: even unrelated changes require review.
 * The real restore workflow will need scoped dependency guards before relaxing it.
 */
export function prepareIndividualRestoreLocal(i:Inventory,a:IndividualDeletionArchiveLocal,competitionId:string,actorId:string,nowMs:number){
  try{
    verifyArchive(a);
    need(ident(actorId)&&clock(nowMs)&&Number.isSafeInteger(nowMs+ttl)&&nowMs>=a.createdAtMs&&competitionId===a.competitionId&&a.status==="ARCHIVED","E1_RESTORE_SCOPE");
    const docs=documents(i),inv=inventoryDigest(i,docs);
    need(inv===a.afterInventoryHash,"E1_RESTORE_CONFLICT");
    const next=applyLocally(docs,a.changes.map(c=>({path:c.path,before:c.after,after:c.before})));
    need(inventoryDigest(i,next)===a.beforeInventoryHash,"E1_RESTORE_INTEGRITY");
    const body:RestoreContent={schema:"M04E1-RESTORE",id:randomUUID(),archiveId:a.id,archiveChecksum:a.checksum,competitionId,actorId,createdAtMs:nowMs,expiresAtMs:nowMs+ttl,inventoryHash:inv};
    return {status:"RESTORE_PREPARED_LOCAL" as const,intent:copy({...body,digest:hash(body)}),...noWrite};
  }catch(e){return fail(e);}
}
export function proposeIndividualRestoreCommitLocal(i:Inventory,a:IndividualDeletionArchiveLocal,intent:RestoreIntent,confirmation:Confirmation){
  try{
    verifyArchive(a);need(intent.schema==="M04E1-RESTORE"&&a.id===intent.archiveId&&a.competitionId===intent.competitionId,"E1_RESTORE_SCOPE");
    validateIntent(intent,confirmation,"RIPRISTINA",a.status==="RESTORED");
    if(a.status==="RESTORED"){
      need(a.restore?.intentId===intent.id&&a.restore.intentDigest===intent.digest&&a.restore.actorId===intent.actorId,"E1_RESTORE_CONFLICT");
      return {status:"ALREADY_RESTORED_LOCAL" as const,archiveId:a.id,changes:[],...noWrite};
    }
    need(a.checksum===intent.archiveChecksum&&confirmation.nowMs>=a.createdAtMs,"E1_ARCHIVE_CONFLICT");
    const docs=documents(i);
    need(inventoryDigest(i,docs)===a.afterInventoryHash&&a.afterInventoryHash===intent.inventoryHash,"E1_RESTORE_CONFLICT");
    const changes=a.changes.map(c=>({path:c.path,before:c.after,after:c.before}));
    need(inventoryDigest(i,applyLocally(docs,changes))===a.beforeInventoryHash,"E1_RESTORE_INTEGRITY");
    const {checksum:previousChecksum,...body}=a;
    const archive=seal({...body,status:"RESTORED",revision:2,restore:{intentId:intent.id,intentDigest:intent.digest,actorId:intent.actorId,restoredAtMs:confirmation.nowMs}});
    return {status:"RESTORE_COMMIT_PLAN_LOCAL" as const,archive,changes:copy(changes),expectedArchiveChecksum:previousChecksum,requiresAtomicCommit:true as const,...noWrite};
  }catch(e){return fail(e);}
}
/** Safe metadata only; access control still belongs to the future server API. */
export function summarizeIndividualArchiveLocal(a:IndividualDeletionArchiveLocal,competitionId:string){
  try{
    verifyArchive(a);need(competitionId===a.competitionId,"E1_SCOPE");
    return {status:"ARCHIVE_SUMMARY_LOCAL" as const,archiveId:a.id,competitionId:a.competitionId,playerId:a.playerId,playerName:a.playerName,seasonId:a.seasonId,classification:a.classification,
      archiveStatus:a.status,revision:a.revision,createdAtMs:a.createdAtMs,restoredAtMs:a.restore?.restoredAtMs??null,documentCount:a.changes.length,...noWrite};
  }catch(e){return fail(e);}
}
