/** M04E3B: ONLY the dedicated loopback Firestore emulator. No production
 * writer, no credentials, no unpinned REST fallback, no automatic retries.
 * This verifies single-Commit atomicity / document preconditions, NOT a global
 * write fence. A phantom in an unrelated collection is not protected by Commit.
 */
import {createRequire} from "node:module";
import {dirname,join} from "node:path";
import {existsSync} from "node:fs";
import {M04E2B2_PROJECT} from "./IndividualDeletionEmulatorRestReader";
import {decodeIndividualFirestoreDocument,encodeIndividualFirestoreFields,fingerprintIndividualFirestoreInventory} from "./IndividualDeletionFirestoreCodec";
import {M04E3A_ARCHIVE_COLLECTION,type proposeIndividualAtomicDeletionLocal,type proposeIndividualAtomicRestoreLocal} from "./IndividualDeletionAtomicPlan";
import {projectIndividualEmulatorFence,INDIVIDUAL_EMULATOR_MUTEX,type IndividualEmulatorFence} from "./IndividualDeletionEmulatorFence";
import {individualDeletionTombstone,individualSeasonDeletionTombstone,isIndividualDeletionMarker,isIndividualDeletionMarkerPath} from "./IndividualDeletionTombstone";
import {summarizeIndividualArchiveLocal,type IndividualDeletionArchiveLocal} from "./IndividualDeletionArchiveProtocol";
import {individualPublicEpochWrite,isIndividualPublicEpochPath,INDIVIDUAL_PUBLIC_EPOCH} from "./IndividualDeletionPublicEpoch";
import {individualLegacyLedgerPaths,isIndividualLegacyLedgerPath} from "./IndividualDeletionLegacyLedger";
import type {readIndividualFirestoreInventory} from "./IndividualDeletionInventoryReader";

type Obj=Record<string,unknown>;
type Plan=Extract<ReturnType<typeof proposeIndividualAtomicDeletionLocal>|ReturnType<typeof proposeIndividualAtomicRestoreLocal>,{status:"ATOMIC_WRITE_PLAN_LOCAL"}>;
type Inventory=Extract<Awaited<ReturnType<typeof readIndividualFirestoreInventory>>,{status:"INVENTORY_LOCAL_COMPLETE"}>;
const host="127.0.0.1:18780",database="projects/"+M04E2B2_PROJECT+"/databases/(default)",prefix=database+"/documents/";
const flags={productionWriteAuthorized:false,internalOnly:true,emulatorOnly:true,requiresProductionWriteFence:true,automaticRetry:false} as const;
function need(v:unknown,code:string):asserts v{if(!v)throw Error(code);}
const plain=(v:unknown):v is Obj=>!!v&&typeof v==="object"&&!Array.isArray(v)&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null);
function exact(v:Obj,keys:string[]){need(Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k)),"E3B_SCHEMA");}
export function assertIndividualAtomicEmulatorIsolation(){
 const e=process.env;
 need(e.NODE_ENV==="test"&&e.LUDI_M04E2B2_ISOLATED==="1"&&e.LUDI_M04E3B_ISOLATED==="1"&&e.FIRESTORE_EMULATOR_HOST===host&&
 e.GCLOUD_PROJECT===M04E2B2_PROJECT&&e.GOOGLE_CLOUD_PROJECT===M04E2B2_PROJECT&&e.FIREBASE_ADMIN_PROJECT_ID===M04E2B2_PROJECT&&e.NEXT_PUBLIC_FIREBASE_PROJECT_ID===M04E2B2_PROJECT&&
 !e.VERCEL&&!e.VERCEL_ENV&&!e.CLOUD_RUN_JOB&&!e.K_SERVICE&&!e.GOOGLE_APPLICATION_CREDENTIALS&&!e.FIREBASE_AUTH_EMULATOR_HOST,"E3B_EMULATOR_ONLY");
}
function time(v:unknown){
 need(typeof v==="string","E3B_TIME");const m=/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})\.(\d{9})Z$/.exec(v);
 need(m&&m[1].slice(0,4)!=="0000","E3B_TIME");const ms=Date.parse(m[1]+"Z");
 need(Number.isFinite(ms)&&new Date(ms).toISOString().slice(0,19)===m[1],"E3B_TIME");
 return {seconds:String(ms/1000),nanos:Number(m[2])};
}
function name(v:unknown):string{
 need(typeof v==="string"&&v.startsWith(prefix),"E3B_SCOPE");const parts=v.slice(prefix.length).split("/");
 need(parts.length%2===0&&parts.every(p=>p.length>0&&p===p.trim()&&p!=="."&&p!==".."&&!/[\x00-\x1f\x7f]/.test(p)),"E3B_PATH");return v;
}
function fields(f:unknown,depth=0):Obj{
 need(depth<100&&plain(f),"E3B_FIELDS");return Object.fromEntries(Object.entries(f).map(([k,v])=>[k,value(v,depth+1)]));
}
// Only called for values that already round-trip through the E2A codec.
function value(v:unknown,depth:number):Obj{
 need(depth<100&&plain(v)&&Object.keys(v).length===1,"E3B_VALUE");const k=Object.keys(v)[0],x=v[k];
 switch(k){
 case "nullValue":return {nullValue:0};
 case "timestampValue":return {timestampValue:time(x)};
 case "doubleValue":return {doubleValue:typeof x==="string"?Number(x):x};
 case "mapValue":need(plain(x),"E3B_VALUE");return {mapValue:{fields:fields(x.fields??{},depth+1)}};
 case "arrayValue":need(plain(x)&&Array.isArray(x.values??[]),"E3B_VALUE");return {arrayValue:{values:((x.values??[]) as unknown[]).map(t=>value(t,depth+1))}};
 case "integerValue":case "booleanValue":case "stringValue":case "referenceValue":case "bytesValue":case "geoPointValue":return {[k]:x};
 default:throw Error("E3B_VALUE");
 }
}
export function individualEmulatorCommitRequest(plan:Plan,i:Inventory,fence?:IndividualEmulatorFence){
 assertIndividualAtomicEmulatorIsolation();
 need(process.env.LUDI_M04E4B_ISOLATED!=="1"||!!fence,"E4B_FENCE_REQUIRED");
 need(i.status==="INVENTORY_LOCAL_COMPLETE"&&i.scope.projectId===M04E2B2_PROJECT&&i.scope.databaseId==="(default)"&&i.productionWriteAuthorized===false&&
 plan.status==="ATOMIC_WRITE_PLAN_LOCAL"&&plan.productionWriteAuthorized===false&&plan.requiresAtomicCommit===true&&plan.requiresWriteFence===true&&
 (plan.kind==="archive"||plan.kind==="restore")&&plan.inventoryFingerprint===i.inventoryFingerprint&&
 fingerprintIndividualFirestoreInventory(i.scope,i.documents)===i.documentsFingerprint,"E3B_PLAN");
 need(Array.isArray(plan.writes)&&plan.writes.length>=3&&plan.writes.length<=400&&Buffer.byteLength(JSON.stringify(plan.writes))<=6*1024*1024,"E3B_LIMIT");
 individualLegacyLedgerPaths(i);
 const expectedEpoch=individualPublicEpochWrite(i,plan.kind);
 const id=plan.archiveId;need(typeof id==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id),"E3B_ARCHIVE");
 const archive=prefix+M04E3A_ARCHIVE_COLLECTION+"/"+id,seen=new Set<string>(),docs=new Map(i.documents.map(d=>[prefix+d.path,d]));
 const last=plan.writes.at(-1);
 need(plain(last)&&plain(last.update)&&last.update.name===archive,"E3B_ARCHIVE");
 const archiveDoc=decodeIndividualFirestoreDocument({name:archive,fields:last.update.fields,createTime:i.readTime,updateTime:i.readTime},i.scope).data;
 need(typeof archiveDoc.payload==="string","E3B_ARCHIVE");
 const a=JSON.parse(archiveDoc.payload) as IndividualDeletionArchiveLocal;
 need(a.id===id&&a.competitionId===archiveDoc.competitionId&&a.checksum===archiveDoc.checksum&&
 summarizeIndividualArchiveLocal(a,a.competitionId).status==="ARCHIVE_SUMMARY_LOCAL"&&a.status===(plan.kind==="archive"?"ARCHIVED":"RESTORED"),"E3B_ARCHIVE");
 need(a.classification!=="B2"||!!a.seasonId,"E3B_TOMBSTONE");
 const marker=a.classification==="B2"?individualSeasonDeletionTombstone(a.playerId,a.competitionId,a.seasonId!,a.id):individualDeletionTombstone(a.playerId,a.competitionId,a.id),markerPath=prefix+marker.path;
 const needsMarker=true;
 const writes=plan.writes.map((w:unknown,index:number)=>{
  need(plain(w),"E3B_SCHEMA");const isDelete=Object.hasOwn(w,"delete");exact(w,[isDelete?"delete":"update","currentDocument"]);
  const u=w.update;
  if(!isDelete){need(plain(u),"E3B_SCHEMA");exact(u,["name","fields"]);}
  const path=name(isDelete?w.delete:(u as Obj).name);
  need(!isIndividualLegacyLedgerPath(path.slice(prefix.length)),"E3A_LEGACY_WRITE");
  need(!seen.has(path),"E3B_DUPLICATE");seen.add(path);
  const isEpoch=path===prefix+INDIVIDUAL_PUBLIC_EPOCH;
  need(isEpoch===(index===plan.writes.length-2)&&(!isIndividualPublicEpochPath(path.slice(prefix.length))||isEpoch)&&(!isEpoch||!isDelete),"E3B_EPOCH");
  const isMarker=path===markerPath;
  if(isIndividualDeletionMarkerPath(path.slice(prefix.length)))need(needsMarker&&isMarker&&isDelete===(plan.kind==="restore"),"E3B_TOMBSTONE");
  const isArchive=path===archive;
  need(isArchive=== (index===plan.writes.length-1)&&(!path.startsWith(prefix+M04E3A_ARCHIVE_COLLECTION+"/")||isArchive)&&(!isArchive||!isDelete),"E3B_ARCHIVE");
  const old=docs.get(path),pre=w.currentDocument;need(plain(pre),"E3B_PRECONDITION");
  if(isMarker)need(!!old===(plan.kind==="restore"),"E3B_TOMBSTONE");
  if(old){exact(pre,["updateTime"]);need(pre.updateTime===old.updateTime&&(!isArchive||plan.kind==="restore"),"E3B_PRECONDITION");}
  else{exact(pre,["exists"]);need(pre.exists===false&&!isDelete&&(isArchive||isMarker?plan.kind==="archive":plan.kind==="restore"),"E3B_PRECONDITION");}
  const currentDocument=old?{updateTime:time(old.updateTime)}:{exists:false};
  if(isDelete){
   if(isMarker)need(old&&isIndividualDeletionMarker(marker.path,old.data)&&JSON.stringify(encodeIndividualFirestoreFields(old.data))===JSON.stringify(encodeIndividualFirestoreFields(marker.after)),"E3B_TOMBSTONE");
   return {delete:path,currentDocument};
  }
  const data=decodeIndividualFirestoreDocument({name:path,fields:(u as Obj).fields,createTime:i.readTime,updateTime:i.readTime},i.scope).data;
  if(isMarker)need(JSON.stringify(encodeIndividualFirestoreFields(data))===JSON.stringify(encodeIndividualFirestoreFields(marker.after)),"E3B_TOMBSTONE");
  if(isEpoch)need(JSON.stringify(encodeIndividualFirestoreFields(data))===JSON.stringify(expectedEpoch.update.fields),"E3B_EPOCH");
  if(isArchive)need(data.archiveId===id&&data.schema==="M04E3A-ARCHIVE"&&typeof data.payload==="string","E3B_ARCHIVE");
  return {update:{name:path,fields:fields(encodeIndividualFirestoreFields(data))},currentDocument};
 });
 need(seen.has(markerPath)===needsMarker,"E3B_TOMBSTONE");
 if(a.classification!=="B2"){
  const profilePath=prefix+"players/"+a.playerId;
  need(plan.writes.some(w=>{const entry=w as Obj;return plan.kind==="archive"?entry.delete===profilePath:plain(entry.update)&&entry.update.name===profilePath;}),"E3B_TOMBSTONE");
 }else{
  need(!seen.has(prefix+"players/"+a.playerId),"E3B_TOMBSTONE");
 }
 if(fence){
  const projected=projectIndividualEmulatorFence(fence);
  need(fence.action===plan.kind&&projected.inventory.inventoryFingerprint===i.inventoryFingerprint&&projected.inventory.documentsFingerprint===i.documentsFingerprint,"E4B_STALE_OR_OWNER");
  need(!seen.has(prefix+INDIVIDUAL_EMULATOR_MUTEX)&&writes.length<400,"E4B_MUTEX_WRITE");
  // The same atomic Commit releases the mutex only if its version still matches.
  // A rejected or ambiguous Commit is never followed by a separate unlock here.
  const guarded:Obj[]=[...writes,{delete:prefix+INDIVIDUAL_EMULATOR_MUTEX,currentDocument:{updateTime:time(projected.lockVersion)}}];
  return {database,writes:guarded};
 }
 return {database,writes};
}
export function createIndividualEmulatorAtomicWriter(){
 assertIndividualAtomicEmulatorIsolation();
 const require=createRequire(import.meta.url),grpc=require("@grpc/grpc-js"),dir=join(dirname(require.resolve("@google-cloud/firestore")),"..","protos");
 let proto:Record<string,any>;
 if(existsSync(join(dir,"v1.json"))){
  const root=require("protobufjs").Root.fromJSON(require(join(dir,"v1.json")));
  proto=Object.fromEntries(["CommitRequest","CommitResponse"].map(n=>[n,root.lookupType("google.firestore.v1."+n)]));
 }else{need(existsSync(join(dir,"firestore_v1_proto_api.js")),"E3B_GRPC_DEFINITIONS");proto=require(join(dir,"firestore_v1_proto_api.js")).google?.firestore?.v1;}
 const T=proto?.CommitRequest,R=proto?.CommitResponse;
 need(T?.fromObject&&T?.encode&&R?.decode&&R?.toObject,"E3B_GRPC_DEFINITIONS");
 const client=new grpc.Client(host,grpc.credentials.createInsecure(),{"grpc.enable_retries":0,"grpc.enable_http_proxy":0,"grpc.max_send_message_length":8*1024*1024,"grpc.max_receive_message_length":8*1024*1024});
 const metadata=new grpc.Metadata();metadata.set("authorization","Bearer owner");let closed=false,busy=false;
 return {
  async commit(plan:Plan,i:Inventory,fence?:IndividualEmulatorFence){
   // Validation errors never dispatch a request. Uncertain outcomes after
   // dispatch must be reconciled via a fresh authoritative read, not retried.
   assertIndividualAtomicEmulatorIsolation();need(!closed&&!busy,"E3B_CLIENT_STATE");
   const request=individualEmulatorCommitRequest(plan,i,fence);
   const payload=Buffer.from(T.encode(T.fromObject(request)).finish());
   need(payload.length<=6*1024*1024,"E3B_LIMIT");busy=true;
   try{
    const response=await new Promise<{error:unknown;result:unknown}>((resolve)=>{
     client.makeUnaryRequest("/google.firestore.v1.Firestore/Commit",(_:unknown)=>payload,(b:Buffer)=>R.toObject(R.decode(b),{longs:String,defaults:false,arrays:false,objects:false}),
      request,metadata,{deadline:Date.now()+15000},(error:unknown,result:unknown)=>resolve({error,result}));
    });
    if(response.error){
     const code=(response.error as {code?:number}).code;
     if(code===5||code===6||code===9||code===10)return {status:"REJECTED_EMULATOR" as const,grpcCode:code,...flags};
     return {status:"UNKNOWN_EMULATOR_OUTCOME" as const,grpcCode:code??null,...flags};
    }
    const r=response.result;
    if(!plain(r)||!plain(r.commitTime)||!Array.isArray(r.writeResults)||r.writeResults.length!==request.writes.length)return {status:"UNKNOWN_EMULATOR_OUTCOME" as const,grpcCode:null,...flags};
    return {status:"COMMITTED_EMULATOR" as const,writeCount:r.writeResults.length,...flags};
   }catch{return {status:"UNKNOWN_EMULATOR_OUTCOME" as const,grpcCode:null,...flags};}
   finally{busy=false;}
  },
  close(){if(!closed){closed=true;client.close();}}
 };
}
