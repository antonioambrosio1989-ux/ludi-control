import {isIndividualDeletionMarker} from "./IndividualDeletionTombstone";
/** M04E2A: pure codec for Firestore REST document/value objects.
 * No SDK, transport, write or authorization. Native tags are internal,
 * never supplied by a browser. Unknown/ambiguous wire types fail closed.
 * The reader must deliver lossless REST values (integerValue as string).
 */
import {createHash} from "node:crypto";

type Obj=Record<string,unknown>;
type Scope={projectId:string;databaseId:string};
type VersionedDocument={scope:Scope;path:string;data:Obj;createTime:string;updateTime:string;fingerprint:string};
type LogicalChange={path:string;before:Obj|null;after:Obj|null};
export const M04E2A_NATIVE_TAG="__ludiM04NativeV1";
const tag=M04E2A_NATIVE_TAG;
const noWrite={productionWriteAuthorized:false,deletionAuthorized:false,restoreAuthorized:false,internalOnly:true} as const;
function need(v:unknown,reason:string):asserts v{if(!v)throw Error(reason);}
const plain=(v:unknown):v is Obj=>!!v&&typeof v==="object"&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null);
const segment=(v:unknown):v is string=>typeof v==="string"&&v.length>0&&Buffer.byteLength(v,"utf8")<=1500&&Buffer.from(v,"utf8").toString("utf8")===v&&!v.includes("/")&&v!=="."&&v!==".."&&!/[\x00-\x1f\x7f]/.test(v);
function exact(v:Obj,required:readonly string[],optional:readonly string[]=[]){
  need(Object.getOwnPropertySymbols(v).length===0&&required.every(k=>Object.hasOwn(v,k))&&Object.keys(v).every(k=>required.includes(k)||optional.includes(k)),"E2A_SCHEMA");
}
function canonical(v:unknown,depth=0):string{
  need(depth<100,"E2A_DEPTH");
  if(v===null||typeof v==="boolean"||typeof v==="string")return JSON.stringify(v);
  if(typeof v==="number"){need(Number.isFinite(v)&&!Object.is(v,-0),"E2A_NUMBER");return JSON.stringify(v);}
  if(Array.isArray(v)){
    need(Object.keys(v).length===v.length&&Array.from({length:v.length},(_,i)=>Object.hasOwn(v,i)).every(Boolean),"E2A_ARRAY");
    return "["+v.map(x=>canonical(x,depth+1)).join(",")+"]";
  }
  need(plain(v)&&Object.getOwnPropertySymbols(v).length===0,"E2A_SCHEMA");
  return "{"+Object.keys(v).sort().map(k=>JSON.stringify(k)+":"+canonical(v[k],depth+1)).join(",")+"}";
}
const hash=(v:unknown)=>createHash("sha256").update(canonical(v)).digest("hex");
const same=(a:unknown,b:unknown)=>canonical(a)===canonical(b);
const copy=<T>(v:T):T=>JSON.parse(canonical(v)) as T;
const timestamp=(v:unknown):string=>{
  need(typeof v==="string","E2A_TIMESTAMP");
  const m=/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(v);
  need(m&&m[1].slice(0,4)!=="0000","E2A_TIMESTAMP");
  const sec=Date.parse(m[1]+"Z");
  need(Number.isFinite(sec)&&new Date(sec).toISOString().slice(0,19)===m[1],"E2A_TIMESTAMP");
  return m[1]+"."+(m[2]??"").padEnd(9,"0")+"Z";
};
function reference(v:unknown):string{
  need(typeof v==="string","E2A_REFERENCE");
  const a=v.split("/");
  need(a.length>=7&&a[0]==="projects"&&a[2]==="databases"&&a[4]==="documents"&&
    segment(a[1])&&segment(a[3])&&a[1]===a[1].trim()&&a[3]===a[3].trim()&&(a.length-5)%2===0&&a.slice(5).every(segment),"E2A_REFERENCE");
  return v;
}
function scopePrefix(s:Scope){
  need(segment(s?.projectId)&&segment(s?.databaseId)&&s.projectId===s.projectId.trim()&&s.databaseId===s.databaseId.trim(),"E2A_SCOPE");
  return "projects/"+s.projectId+"/databases/"+s.databaseId+"/documents/";
}
function pathOk(v:unknown):v is string{
  return typeof v==="string"&&v.split("/").length%2===0&&v.split("/").every(segment);
}
function integer(v:unknown):string{
  need(typeof v==="string"&&/^(0|-?[1-9]\d{0,18})$/.test(v),"E2A_INT64");
  const n=BigInt(v);
  need(n>=-(BigInt(1)<<BigInt(63))&&n<=(BigInt(1)<<BigInt(63))-BigInt(1),"E2A_INT64");
  return v;
}
function bytes(v:unknown):string{
  need(typeof v==="string"&&/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(v)&&Buffer.from(v,"base64").toString("base64")===v,"E2A_BYTES");
  return v;
}
const finite=(v:unknown):v is number=>typeof v==="number"&&Number.isFinite(v)&&!Object.is(v,-0);
const native=(kind:string,value:unknown)=>({[tag]:kind,value});
function geo(v:unknown):Obj{
  need(plain(v),"E2A_GEO");
  exact(v,[],["latitude","longitude"]);
  const latitude=v.latitude===undefined?0:v.latitude,longitude=v.longitude===undefined?0:v.longitude;
  need(finite(latitude)&&finite(longitude)&&latitude>=-90&&latitude<=90&&longitude>=-180&&longitude<=180,"E2A_GEO");
  return {latitude,longitude};
}
function decodeFields(v:unknown,depth:number):Obj{
  need(depth<100&&plain(v)&&!Object.hasOwn(v,tag)&&Object.getOwnPropertySymbols(v).length===0,"E2A_RESERVED_OR_SCHEMA");
  return Object.fromEntries(Object.keys(v).map(k=>[k,decodeValue(v[k],depth+1)]));
}
function decodeValue(v:unknown,depth=0):unknown{
  need(depth<100&&plain(v)&&Object.keys(v).length===1&&Object.getOwnPropertySymbols(v).length===0,"E2A_VALUE");
  const [kind]=Object.keys(v),x=v[kind];
  switch(kind){
    case "nullValue":need(x===null,"E2A_VALUE");return null;
    case "booleanValue":need(typeof x==="boolean","E2A_VALUE");return x;
    case "stringValue":need(typeof x==="string","E2A_VALUE");return x;
    case "integerValue":{
      const s=integer(x),n=Number(s);
      return Number.isSafeInteger(n)?n:native("int64",s);
    }
    case "doubleValue":
      // A mathematical integer stored as double must not silently become int64.
      // Tag safe integral doubles and special values; large finite doubles remain doubles.
      if(finite(x))return Number.isSafeInteger(x)?native("double",x):x;
      if(x==="NaN"||x==="Infinity"||x==="-Infinity")return native("double",x);
      // Negative zero is deliberately unsupported: ordinary JSON loses its sign.
      throw Error("E2A_DOUBLE_REVIEW");
    case "timestampValue":return native("timestamp",timestamp(x));
    case "referenceValue":return native("reference",reference(x));
    case "bytesValue":return native("bytes",bytes(x));
    case "geoPointValue":return native("geo",geo(x));
    case "mapValue":need(plain(x),"E2A_VALUE");exact(x,[],["fields"]);return decodeFields(x.fields===undefined?{}:x.fields,depth+1);
    case "arrayValue":
      need(plain(x),"E2A_VALUE");exact(x,[],["values"]);
      const values=x.values;
      if(values===undefined)return [];
      need(Array.isArray(values)&&Object.keys(values).length===values.length&&Array.from({length:values.length},(_,i)=>Object.hasOwn(values,i)).every(Boolean),"E2A_ARRAY");
      return values.map(item=>{const decoded=decodeValue(item,depth+1);need(!Array.isArray(decoded),"E2A_ARRAY");return decoded;});
    default:throw Error("E2A_UNSUPPORTED_TYPE");
  }
}
function encodeFields(v:unknown,depth:number):Obj{
  need(depth<100&&plain(v)&&!Object.hasOwn(v,tag)&&Object.getOwnPropertySymbols(v).length===0,"E2A_RESERVED_OR_SCHEMA");
  return Object.fromEntries(Object.keys(v).map(k=>[k,encodeValue(v[k],depth+1)]));
}
function encodeValue(v:unknown,depth=0):Obj{
  need(depth<100,"E2A_DEPTH");
  if(v===null)return {nullValue:null};
  if(typeof v==="boolean")return {booleanValue:v};
  if(typeof v==="string")return {stringValue:v};
  if(finite(v))return Number.isSafeInteger(v)?{integerValue:String(v)}:{doubleValue:v};
  if(Array.isArray(v)){
    need(Object.keys(v).length===v.length&&Array.from({length:v.length},(_,i)=>Object.hasOwn(v,i)).every(Boolean),"E2A_ARRAY");
    return {arrayValue:{values:v.map(x=>{need(!Array.isArray(x),"E2A_ARRAY");return encodeValue(x,depth+1);})}};
  }
  need(plain(v),"E2A_VALUE");
  if(!Object.hasOwn(v,tag))return {mapValue:{fields:encodeFields(v,depth+1)}};
  exact(v,[tag,"value"]);
  const x=v.value;
  switch(v[tag]){
    case "int64":{const s=integer(x);need(!Number.isSafeInteger(Number(s)),"E2A_TAG");return {integerValue:s};}
    case "double":need(finite(x)&&Number.isSafeInteger(x)||x==="NaN"||x==="Infinity"||x==="-Infinity","E2A_TAG");return {doubleValue:x};
    case "timestamp":return {timestampValue:timestamp(x)};
    case "reference":return {referenceValue:reference(x)};
    case "bytes":return {bytesValue:bytes(x)};
    case "geo":return {geoPointValue:geo(x)};
    default:throw Error("E2A_TAG");
  }
}
/** Normalized representation, preserving native type and nanosecond precision.
 * No native marker can originate from a user-controlled Firestore map.
 */
export function decodeIndividualFirestoreDocument(raw:unknown,scope:Scope):VersionedDocument{
  need(plain(raw),"E2A_DOCUMENT");exact(raw,["name","createTime","updateTime"],["fields"]);
  const name=reference(raw.name),prefix=scopePrefix(scope);
  need(name.startsWith(prefix),"E2A_SCOPE");
  const path=name.slice(prefix.length),createTime=timestamp(raw.createTime),updateTime=timestamp(raw.updateTime);
  need(pathOk(path)&&updateTime>=createTime,"E2A_VERSION");
  const data=decodeFields(raw.fields===undefined?{}:raw.fields,0);
  // Return a detached, canonical logical image and a fingerprint of all version data.
  const body={scope:{projectId:scope.projectId,databaseId:scope.databaseId},path,data,createTime,updateTime};
  return copy({...body,fingerprint:hash(body)});
}
export function encodeIndividualFirestoreFields(data:unknown):Obj{
  return copy(encodeFields(data,0));
}
function verified(d:VersionedDocument,scope:Scope){
  need(scopePrefix(d.scope)===scopePrefix(scope)&&pathOk(d.path)&&timestamp(d.createTime)===d.createTime&&timestamp(d.updateTime)===d.updateTime&&d.updateTime>=d.createTime&&
    plain(d.data)&&hash({scope:d.scope,path:d.path,data:d.data,createTime:d.createTime,updateTime:d.updateTime})===d.fingerprint,"E2A_FINGERPRINT");
  const fields=encodeIndividualFirestoreFields(d.data);
  need(same(decodeFields(fields,0),d.data),"E2A_ROUNDTRIP");
}
/** Build a typed write proposal only. The real coordinator must read the
 * namespace at a consistent snapshot, bind the reviewed versions, persist
 * archives atomically and enforce these preconditions in a transaction.
 * Missing-document creation is allowed only for a trusted restore plan or
 * a validated individual-deletion tombstone. The atomic writer binds the latter to the archive.
 */
export function fingerprintIndividualFirestoreInventory(scope:Scope,docs:readonly VersionedDocument[]):string{
  scopePrefix(scope);
  const seen=new Set<string>();
  for(const d of docs){verified(d,scope);need(!seen.has(d.path),"E2A_DUPLICATE");seen.add(d.path);}
  return hash({scope,documents:docs.map(d=>({path:d.path,fingerprint:d.fingerprint})).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0)});
}
export function projectIndividualFirestoreChanges(scope:Scope,docs:readonly VersionedDocument[],changes:readonly LogicalChange[],kind:"archive"|"restore",reviewedInventoryFingerprint:string){
  try{
    need(kind==="archive"||kind==="restore","E2A_CONTEXT");
    const prefix=scopePrefix(scope);
    need(fingerprintIndividualFirestoreInventory(scope,docs)===reviewedInventoryFingerprint,"E2A_STALE_INVENTORY");
    const byPath=new Map<string,VersionedDocument>();
    for(const d of docs)byPath.set(d.path,d);
    const seen=new Set<string>(),writes:Obj[]=[],originals:Obj[]=[];
    for(const c of changes){
      need(pathOk(c.path)&&c.path.split("/").every(x=>x===x.trim())&&!seen.has(c.path)&&(c.before===null||plain(c.before))&&(c.after===null||plain(c.after))&&!same(c.before,c.after),"E2A_CHANGE");
      const d=byPath.get(c.path);
      need(same(d?.data??null,c.before)&&(kind==="restore"||!!d||isIndividualDeletionMarker(c.path,c.after)),"E2A_STALE");
      seen.add(c.path);const name=prefix+c.path;
      const currentDocument=d?{updateTime:d.updateTime}:{exists:false};
      const after=c.after===null?null:encodeIndividualFirestoreFields(c.after);
      // Reject malformed tags even in a newly constructed projection.
      if(after!==null)need(same(decodeFields(after,0),c.after),"E2A_ROUNDTRIP");
      writes.push(after===null?{delete:name,currentDocument}:{update:{name,fields:after},currentDocument});
      originals.push({path:c.path,before:d?{name,fields:encodeIndividualFirestoreFields(d.data),createTime:d.createTime,updateTime:d.updateTime,fingerprint:d.fingerprint}:null,
        after:after===null?null:{name,fields:after}});
    }
    need(writes.length>0,"E2A_EMPTY");
    return {status:"TYPED_PLAN_LOCAL" as const,writes:copy(writes),originals:copy(originals),requiresAtomicCommit:true as const,...noWrite};
  }catch(e){return {status:"REVIEW" as const,reason:e instanceof Error&&/^E2A_[A-Z0-9_]+$/.test(e.message)?e.message:"E2A_REVIEW",writes:[],originals:[],...noWrite};}
}
