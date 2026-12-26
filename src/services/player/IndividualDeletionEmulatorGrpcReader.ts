/** M04E2B2 FIX1: pinned gRPC listing on the isolated demo emulator.
 * REST GET timestamp transcoding is not trusted on that emulator.
 * No fallback to unpinned reads, no write RPC, no production address.
 * The existing REST runQuery obtains the server snapshot; both listing
 * RPCs receive exactly its seconds/nanos via protobuf.
 */
import {createRequire} from "node:module";
import {dirname,join} from "node:path";
import {existsSync} from "node:fs";
import {createIndividualEmulatorRestReader,M04E2B2_PROJECT} from "./IndividualDeletionEmulatorRestReader";
import type {IndividualInventoryReadTransport} from "./IndividualDeletionInventoryReader";

type Obj=Record<string,unknown>;
type Rpc=(method:"ListDocuments"|"ListCollectionIds",request:Obj,signal:AbortSignal)=>Promise<unknown>;
function need(v:unknown,code:string):asserts v{if(!v)throw Error(code);}
const plain=(v:unknown):v is Obj=>!!v&&typeof v==="object"&&!Array.isArray(v)&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null);
function exact(v:Obj,required:string[],optional:string[]=[]){
 need(required.every(k=>Object.hasOwn(v,k))&&Object.keys(v).every(k=>required.includes(k)||optional.includes(k)),"E2B_GRPC_SCHEMA");
}
const segment=(s:unknown):s is string=>typeof s==="string"&&s.length>0&&s===s.trim()&&!s.includes("/")&&s!=="."&&s!==".."&&!/[\x00-\x1f\x7f]/.test(s);
function isolate(){
 const e=process.env;
 need(e.NODE_ENV==="test"&&e.LUDI_M04E2B2_ISOLATED==="1"&&e.GCLOUD_PROJECT===M04E2B2_PROJECT&&e.GOOGLE_CLOUD_PROJECT===M04E2B2_PROJECT&&e.FIREBASE_ADMIN_PROJECT_ID===M04E2B2_PROJECT&&!e.VERCEL&&!e.CLOUD_RUN_JOB&&!e.K_SERVICE&&!e.GOOGLE_APPLICATION_CREDENTIALS&&!e.FIREBASE_AUTH_EMULATOR_HOST,"E2B_EMULATOR_ONLY");
 const m=/^127\.0\.0\.1:([1-9]\d{0,4})$/.exec(e.FIRESTORE_EMULATOR_HOST??"");
 need(m&&Number(m[1])>=1024&&Number(m[1])<=65535,"E2B_EMULATOR_ONLY");
 return "127.0.0.1:"+m[1];
}
function long(v:unknown):string{
 need(typeof v==="string"&&/^(0|-?[1-9]\d{0,18})$/.test(v),"E2B_GRPC_INT64");
 const n=BigInt(v);
 need(n>=-(BigInt(1)<<BigInt(63))&&n<=(BigInt(1)<<BigInt(63))-BigInt(1),"E2B_GRPC_INT64");
 return v;
}
export function individualGrpcReadTime(v:string){
 const m=/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})\.(\d{9})Z$/.exec(v);
 need(m&&m[2].endsWith("000"),"E2B_TIME");
 const ms=Date.parse(m[1]+"Z");
 need(Number.isFinite(ms)&&new Date(ms).toISOString().slice(0,19)===m[1]&&m[1].slice(0,4)!=="0000","E2B_TIME");
 return {seconds:String(ms/1000),nanos:Number(m[2])};
}
function time(v:unknown){
 need(plain(v),"E2B_GRPC_TIMESTAMP");exact(v,[],["seconds","nanos"]);
 const seconds=Number(v.seconds===undefined?"0":long(v.seconds)),nanos=v.nanos??0;
 need(Number.isSafeInteger(seconds)&&seconds>=-62135596800&&seconds<=253402300799&&typeof nanos==="number"&&Number.isInteger(nanos)&&nanos>=0&&nanos<1e9,"E2B_GRPC_TIMESTAMP");
 return new Date(seconds*1000).toISOString().slice(0,19)+"."+String(nanos).padStart(9,"0")+"Z";
}
function fields(v:unknown,depth:number):Obj{
 need(depth<90&&plain(v),"E2B_GRPC_SCHEMA");
 return Object.fromEntries(Object.entries(v).map(([k,x])=>[k,value(x,depth+1)]));
}
function value(v:unknown,depth:number):Obj{
 need(depth<90&&plain(v)&&Object.keys(v).length===1,"E2B_GRPC_VALUE");
 const k=Object.keys(v)[0],x=v[k];
 switch(k){
  case "nullValue":need(x==="NULL_VALUE"||x===0,"E2B_GRPC_VALUE");return {nullValue:null};
  case "integerValue":return {integerValue:long(x)};
  case "timestampValue":return {timestampValue:time(x)};
  case "doubleValue":
   need(typeof x==="number"&&!Object.is(x,-0),"E2B_GRPC_VALUE");
   return {doubleValue:Number.isFinite(x)?x:Number.isNaN(x)?"NaN":x>0?"Infinity":"-Infinity"};
  case "booleanValue":need(typeof x==="boolean","E2B_GRPC_VALUE");return {[k]:x};
  case "stringValue":case "referenceValue":case "bytesValue":need(typeof x==="string","E2B_GRPC_VALUE");return {[k]:x};
  case "geoPointValue":need(plain(x),"E2B_GRPC_VALUE");exact(x,[],["latitude","longitude"]);return {[k]:x};
  case "mapValue":need(plain(x),"E2B_GRPC_VALUE");exact(x,[],["fields"]);return {mapValue:{fields:fields(x.fields??{},depth+1)}};
  case "arrayValue":{
   need(plain(x),"E2B_GRPC_VALUE");exact(x,[],["values"]);
   const items=x.values??[];need(Array.isArray(items),"E2B_GRPC_VALUE");
   return {arrayValue:{values:items.map(t=>value(t,depth+1))}};
  }
  default:throw Error("E2B_GRPC_VALUE");
 }
}
/** Input is generated protobuf toObject with longs/bytes String and no defaults.
 * Missing ancestors must have neither timestamps nor fields, as for REST.
 * E2A remains the authoritative type/shape validator after conversion.
 */
export function individualGrpcDocumentToRest(doc:unknown):Obj{
 need(plain(doc),"E2B_GRPC_SCHEMA");exact(doc,["name"],["fields","createTime","updateTime"]);
 need(typeof doc.name==="string"&&doc.name.length>0,"E2B_GRPC_SCHEMA");
 if(doc.createTime===undefined&&doc.updateTime===undefined){need(doc.fields===undefined||plain(doc.fields)&&Object.keys(doc.fields).length===0,"E2B_GRPC_SCHEMA");return {name:doc.name};}
 need(doc.createTime!==undefined&&doc.updateTime!==undefined,"E2B_GRPC_SCHEMA");
 return {name:doc.name,fields:fields(doc.fields??{},0),createTime:time(doc.createTime),updateTime:time(doc.updateTime)};
}
export function createIndividualGrpcListingTransport(rpc:Rpc,pageSize=100):IndividualInventoryReadTransport{
 const host=isolate();
 need(Number.isSafeInteger(pageSize)&&pageSize>=1&&pageSize<=100,"E2B_LIMIT_CONFIG");
 function input(r:Parameters<IndividualInventoryReadTransport["listCollectionIds"]>[0]){
  need(isolate()===host,"E2B_EMULATOR_ONLY");
  need(r.scope.projectId===M04E2B2_PROJECT&&r.scope.databaseId==="(default)","E2B_DOCUMENT_SCOPE");
  const parts=r.parent===""?[]:r.parent.split("/");
  need(parts.length%2===0&&parts.every(segment),"E2B_DOCUMENT_SCOPE");
  need(r.pageToken===undefined||typeof r.pageToken==="string"&&r.pageToken.length<=16384,"E2B_PAGE_TOKEN");
  return {parent:"projects/"+M04E2B2_PROJECT+"/databases/(default)/documents"+(parts.length?"/"+parts.join("/"):""),pageSize,readTime:individualGrpcReadTime(r.readTime),...(r.pageToken?{pageToken:r.pageToken}:{})};
 }
 function page(raw:unknown,key:"collectionIds"|"documents",readTime:string){
  need(plain(raw),"E2B_GRPC_SCHEMA");exact(raw,[],[key,"nextPageToken"]);
  const rows=raw[key]??[];
  need(Array.isArray(rows)&&(raw.nextPageToken===undefined||typeof raw.nextPageToken==="string"),"E2B_GRPC_SCHEMA");
  return {readTime,[key]:key==="documents"?rows.map(individualGrpcDocumentToRest):rows,...(raw.nextPageToken===undefined?{}:{nextPageToken:raw.nextPageToken})};
 }
 return {
  async listCollectionIds(r){return page(await rpc("ListCollectionIds",input(r),r.signal),"collectionIds",r.readTime);},
  async listDocuments(r){need(segment(r.collectionId)&&r.showMissing===true,"E2B_DOCUMENT_SCOPE");return page(await rpc("ListDocuments",{...input(r),collectionId:r.collectionId,showMissing:true},r.signal),"documents",r.readTime);}
 };
}
/** Load the generated protobuf definitions from the installed Firestore package.
 * The package is already pinned in package-lock.json. No npm installation.
 * If its generated layout changes, fail closed. No low-level REST fallback.
 */
export function createIndividualEmulatorGrpcReader(pageSize=100){
 const host=isolate(),rest=createIndividualEmulatorRestReader(pageSize);
 const require=createRequire(import.meta.url);
 const grpc=require("@grpc/grpc-js");
 const firestoreEntry=require.resolve("@google-cloud/firestore");
 const dir=join(dirname(firestoreEntry),"..","protos");
 const names=["ListDocumentsRequest","ListDocumentsResponse","ListCollectionIdsRequest","ListCollectionIdsResponse"];
 let proto:Record<string,any>;
 if(existsSync(join(dir,"v1.json"))){
  const root=require("protobufjs").Root.fromJSON(require(join(dir,"v1.json")));
  proto=Object.fromEntries(names.map(n=>[n,root.lookupType("google.firestore.v1."+n)]));
 }else{
  need(existsSync(join(dir,"firestore_v1_proto_api.js")),"E2B_GRPC_DEFINITIONS");
  proto=require(join(dir,"firestore_v1_proto_api.js")).google?.firestore?.v1;
 }
 need(proto&&names.every(n=>proto[n]?.fromObject&&proto[n]?.encode&&proto[n]?.decode&&proto[n]?.toObject),"E2B_GRPC_DEFINITIONS");
 const client=new grpc.Client(host,grpc.credentials.createInsecure(),{"grpc.max_receive_message_length":16*1024*1024,"grpc.enable_retries":0,"grpc.enable_http_proxy":0});
 const metadata=new grpc.Metadata();metadata.set("authorization","Bearer owner");
 let closed=false;
 const rpc:Rpc=(method,request,signal)=>{
  need(isolate()===host&&!closed,"E2B_EMULATOR_ONLY");
  need(!signal.aborted,"E2B_TIMEOUT");
  const T=proto[method+"Request"],R=proto[method+"Response"];
  return new Promise((resolve,reject)=>{
   function abort(){call.cancel();}
   const call=client.makeUnaryRequest("/google.firestore.v1.Firestore/"+method,
    (v:Obj)=>Buffer.from(T.encode(T.fromObject(v)).finish()),
    (b:Buffer)=>R.toObject(R.decode(b),{longs:String,bytes:String,enums:String,defaults:false,arrays:false,objects:false,oneofs:false}),
    request,metadata,{deadline:Date.now()+15000},(error:unknown,result:unknown)=>{
     signal.removeEventListener("abort",abort);
     if(error){const code=(error as {code?:unknown}).code;reject(Error(code===3?"E2B_GRPC_INVALID_ARGUMENT":"E2B_GRPC_READ_FAILED"));}
     else resolve(result);
    });
   signal.addEventListener("abort",abort,{once:true});if(signal.aborted)abort();
  });
 };
 return {scope:rest.scope,acquireSnapshot:rest.acquireSnapshot,transport:createIndividualGrpcListingTransport(rpc,pageSize),
 close(){if(!closed){closed=true;client.close();}}};
}
