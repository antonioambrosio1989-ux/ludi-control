/** M04E4C2: narrowly recognize immutable administrative history from A12.
 * Never author, rewrite or erase these records. A disabled legacy gate is a
 * necessary condition, not proof that all privileged writers are quiescent.
 * Only canonical, structurally verified terminal or expired-unconfirmed rows
 * may be excluded from the sporting scan; full inventory fingerprints retain
 * their contents, topology and versions. No network or production writer.
 */
import {createHash} from "node:crypto";
import {M04E2A_NATIVE_TAG} from "./IndividualDeletionFirestoreCodec";
import type {readIndividualFirestoreInventory} from "./IndividualDeletionInventoryReader";

type Inventory=Extract<Awaited<ReturnType<typeof readIndividualFirestoreInventory>>,{status:"INVENTORY_LOCAL_COMPLETE"}>;
type Data=Record<string,unknown>;
const jobs="playerCleanupAutonomousJobs",requests="playerCleanupAutonomousRequests",gatePath=jobs+"/__production_gate";
export function isIndividualLegacyLedgerPath(path:string){return [jobs,requests].includes(path.split("/")[0]);}
const plain=(v:unknown):v is Data=>!!v&&typeof v==="object"&&!Array.isArray(v)&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null);
function need(v:unknown,code="E3A_LEGACY_SCHEMA"):asserts v{if(!v)throw Error(code);}
const uid=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const uuid=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const hash=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
const validId=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,180}$/.test(v);
const action=(v:unknown):v is "archive"|"restore"=>v==="archive"||v==="restore";
const integer=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v);
const sha=(v:string|Buffer)=>createHash("sha256").update(v).digest("hex");
function exact(d:Data,required:string[],optional:string[]=[]){
 need(required.every(k=>Object.hasOwn(d,k))&&Object.keys(d).every(k=>required.includes(k)||optional.includes(k)));
}
function selection(x:unknown){
 need(plain(x)&&uid(x.competitionId)&&Array.isArray(x.playerIds)&&x.playerIds.length>=1&&x.playerIds.length<=5&&x.playerIds.every(validId)&&new Set(x.playerIds).size===x.playerIds.length);
 const ids=x.playerIds as string[];
 need(!ids.some(id=>id.startsWith("cleanup-e4-fixture-")||id.startsWith("cleanup-rehearsal-")));
 return {competitionId:x.competitionId,playerIds:[...ids].sort()};
}
function raw(v:unknown){
 need(plain(v));exact(v,[M04E2A_NATIVE_TAG,"value"]);
 need(v[M04E2A_NATIVE_TAG]==="bytes"&&typeof v.value==="string"&&v.value.length<=2732);
 const b=Buffer.from(v.value,"base64");need(b.length>=1&&b.length<=2048&&b.toString("base64")===v.value);
 return b;
}
function parse(b:Buffer):unknown{try{return JSON.parse(b.toString("utf8"));}catch{throw Error("E3A_LEGACY_SCHEMA");}}
function bounds(d:Data,ttl:number){
 need(integer(d.createdAtMs)&&integer(d.expiresAtMs)&&d.createdAtMs>0&&d.expiresAtMs-d.createdAtMs===ttl);
 return d.expiresAtMs;
}
function changed(d:Data){need(integer(d.changedDocuments)&&d.changedDocuments>=1&&d.changedDocuments<=45);}
function epoch(d:Data){need(integer(d.epoch)&&d.epoch>=2);}
function jobRow(id:string,d:Data,now:number){
 exact(d,["schemaVersion","jobId","adminUid","action","selectionFingerprint","planDigest","status","createdAtMs","expiresAtMs","workerToken"],["selectionPayload","commit","recoveryWitness"]);
 need(uuid(id)&&d.jobId===id&&uid(d.adminUid)&&action(d.action)&&hash(d.selectionFingerprint)&&hash(d.planDigest)&&(d.schemaVersion===1||d.schemaVersion===2));
 const expires=bounds(d,600000);
 need(typeof d.status==="string");
 const terminal=["cancelled","aborted_before_mutation","committed","recovered_without_commit"].includes(d.status);
 need(terminal||(d.status==="awaiting_confirmation"&&expires<=now),"E3A_LEGACY_ACTIVE");
 need(d.workerToken===null);
 if(d.status==="committed"){
  need(plain(d.commit));exact(d.commit,["batchId","changedDocuments","epoch"]);
  need(typeof d.commit.batchId==="string"&&/^batch-[a-f0-9]{64}$/.test(d.commit.batchId));changed(d.commit);epoch(d.commit);
 }else need(!Object.hasOwn(d,"commit"));
 need(!Object.hasOwn(d,"recoveryWitness")||hash(d.recoveryWitness));
 need(d.status!=="recovered_without_commit"||hash(d.recoveryWitness));
 if(d.schemaVersion===2){
  const b=raw(d.selectionPayload),s=selection(parse(b));
  need(b.equals(Buffer.from(JSON.stringify(s)))&&sha(b)===d.selectionFingerprint);
 }else need(!Object.hasOwn(d,"selectionPayload"));
 return d;
}
function requestRow(id:string,d:Data,byJob:Map<string,Data>){
 exact(d,["kind","jobId","phase","adminUid","payload","fingerprint","createdAtMs","expiresAtMs","status","workerToken"],["result","launch"]);
 need(uuid(d.jobId)&&uid(d.adminUid)&&(d.phase==="prepare"||d.phase==="execute")&&id===d.jobId+"-"+d.phase&&d.kind==="cleanup-dispatch-v1"&&hash(d.fingerprint));
 bounds(d,1200000);
 need(d.status==="succeeded","E3A_LEGACY_ACTIVE");need(d.workerToken===null);
 if(Object.hasOwn(d,"launch")){
  need(plain(d.launch));exact(d.launch,["state","nonce","executionName"]);
  need(d.launch.state==="bound"&&uuid(d.launch.nonce)&&typeof d.launch.executionName==="string"&&/^ludi-cleanup-autonomous-prod-[a-z0-9]{5,32}$/.test(d.launch.executionName));
 }
 const b=raw(d.payload),x=parse(b);
 need(plain(x));
 let payload:Data;
 if(d.phase==="prepare"){need(x.phase==="prepare"&&action(x.action));payload={phase:"prepare",action:x.action,...selection(x)};}
 else{need(x.phase==="execute"&&hash(x.planDigest));payload={phase:"execute",planDigest:x.planDigest};}
 need(b.equals(Buffer.from(JSON.stringify(payload)))&&sha(JSON.stringify([d.jobId,d.phase,d.adminUid,b.toString("base64")]))===d.fingerprint);
 const r=d.result;need(plain(r));
 exact(r,["status","planDigest","changedDocuments",...(d.phase==="execute"?["epoch"]:[])]);
 need(hash(r.planDigest));changed(r);
 const j=byJob.get(d.jobId);need(j&&j.adminUid===d.adminUid&&j.planDigest===r.planDigest,"E3A_LEGACY_BINDING");
 if(d.phase==="prepare"){
  need(r.status==="awaiting_confirmation"&&j.action===payload.action&&j.selectionFingerprint===sha(JSON.stringify({competitionId:payload.competitionId,playerIds:payload.playerIds})),"E3A_LEGACY_BINDING");
 }else{
  need(r.status==="committed"&&j.status==="committed"&&r.planDigest===payload.planDigest&&plain(j.commit)&&j.commit.epoch===r.epoch&&j.commit.changedDocuments===r.changedDocuments,"E3A_LEGACY_BINDING");epoch(r);
 }
}
export function individualLegacyLedgerPaths(i:Inventory):ReadonlySet<string>{
 const rows=i.documents.filter(d=>isIndividualLegacyLedgerPath(d.path));
 const gate=rows.find(d=>d.path===gatePath);
 const cs=i.collections.filter(isIndividualLegacyLedgerPath);
 need(cs.every(c=>c===jobs||c===requests)&&!i.missingAncestors.some(isIndividualLegacyLedgerPath)&&rows.every(r=>r.path.split("/").length===2),"E3A_LEGACY_TOPOLOGY");
 if(!rows.length){need(cs.length===0,"E3A_LEGACY_TOPOLOGY");return new Set();}
 need(gate,"E3A_LEGACY_GATE");
 exact(gate.data,["kind","version","database","enabled"]);
 need(gate.data.kind==="cleanup-autonomous-production-v1"&&gate.data.version==="a12"&&gate.data.database==="default","E3A_LEGACY_GATE");
 need(gate.data.enabled===false,"E3A_LEGACY_GATE");
 const now=Date.parse(i.readTime);need(Number.isFinite(now));
 const byJob=new Map<string,Data>();
 for(const r of rows)if(r.path.startsWith(jobs+"/")&&r.path!==gatePath){const id=r.path.split("/")[1];byJob.set(id,jobRow(id,r.data,now));}
 for(const r of rows)if(r.path.startsWith(requests+"/"))requestRow(r.path.split("/")[1],r.data,byJob);
 return new Set(rows.map(r=>r.path));
}
