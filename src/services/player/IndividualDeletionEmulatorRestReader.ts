/** M04E2B2: actual Firestore REST read transport, restricted to an isolated
 * localhost demo emulator. No production host, credentials or write method.
 * Snapshot is acquired from a server runQuery response; list endpoints use
 * the documented explicit readTime selector, not local wall clock.
 */
import type {IndividualInventoryReadTransport} from "./IndividualDeletionInventoryReader";

export const M04E2B2_PROJECT="demo-ludi-individual-m04e2b2";
const DB="(default)";
const SCOPE={projectId:M04E2B2_PROJECT,databaseId:DB};
type Obj=Record<string,unknown>;
function requireValue(v:unknown,code:string):asserts v{if(!v)throw Error(code);}
const plain=(v:unknown):v is Obj=>!!v&&typeof v==="object"&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype;
const segment=(s:unknown):s is string=>typeof s==="string"&&s.length>0&&s===s.trim()&&!s.includes("/")&&s!=="."&&s!==".."&&!/[\x00-\x1f\x7f]/.test(s);
function timestamp(v:unknown):string{
 requireValue(typeof v==="string","E2B_TIME");
 const m=/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(v);
 requireValue(m&&m[1].slice(0,4)!=="0000","E2B_TIME");
 const seconds=Date.parse(m[1]+"Z"),fraction=(m[2]??"").padEnd(9,"0");
 requireValue(Number.isFinite(seconds)&&new Date(seconds).toISOString().slice(0,19)===m[1]&&fraction.endsWith("000"),"E2B_TIME");
 return m[1]+"."+fraction+"Z";
}
function isolatedOrigin(){
 const e=process.env;
 requireValue(e.NODE_ENV==="test"&&e.LUDI_M04E2B2_ISOLATED==="1"&&e.GCLOUD_PROJECT===M04E2B2_PROJECT&&
  e.GOOGLE_CLOUD_PROJECT===M04E2B2_PROJECT&&e.FIREBASE_ADMIN_PROJECT_ID===M04E2B2_PROJECT&&
  !e.VERCEL&&!e.CLOUD_RUN_JOB&&!e.K_SERVICE&&!e.GOOGLE_APPLICATION_CREDENTIALS&&!e.FIREBASE_AUTH_EMULATOR_HOST,"E2B_EMULATOR_ONLY");
 const m=/^127\.0\.0\.1:([1-9]\d{0,4})$/.exec(e.FIRESTORE_EMULATOR_HOST??"");
 requireValue(m&&Number(m[1])>=1024&&Number(m[1])<=65535,"E2B_EMULATOR_ONLY");
 return "http://127.0.0.1:"+m[1];
}
function parentUrl(base:string,parent:string){
 if(parent==="")return base;
 const parts=parent.split("/");
 requireValue(parts.length%2===0&&parts.every(segment),"E2B_DOCUMENT_SCOPE");
 return base+"/"+parts.map(encodeURIComponent).join("/");
}
const MAX_RESPONSE=16*1024*1024;
async function boundedJSON(response:Response){
 requireValue(response.ok,"E2B_HTTP");
 requireValue(response.body&&/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type")??""),"E2B_PAGE_SCHEMA");
 const reader=response.body.getReader(),chunks:Uint8Array[]=[];let size=0;
 try{
  while(true){
   const {done,value}=await reader.read();if(done)break;
   size+=value.byteLength;requireValue(size<=MAX_RESPONSE,"E2B_LIMIT");chunks.push(value);
  }
  return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks))) as unknown;
 }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
function normalizePage(raw:unknown,key:"collectionIds"|"documents",readTime:string){
 requireValue(plain(raw)&&Object.keys(raw).every(k=>k===key||k==="nextPageToken"),"E2B_PAGE_SCHEMA");
 const rows=raw[key]===undefined?[]:raw[key];
 requireValue(Array.isArray(rows),"E2B_PAGE_SCHEMA");
 requireValue(raw.nextPageToken===undefined||typeof raw.nextPageToken==="string","E2B_PAGE_TOKEN");
 // The REST list responses do not contain a server readTime. This envelope
 // records the exact selector sent and accepted, NOT an independent echo.
 return {readTime,[key]:rows,...(raw.nextPageToken===undefined?{}:{nextPageToken:raw.nextPageToken})};
}
/** Only the dedicated demo emulator. Fixture writes are outside this module. */
export function createIndividualEmulatorRestReader(pageSize=100){
 requireValue(Number.isSafeInteger(pageSize)&&pageSize>=1&&pageSize<=100,"E2B_LIMIT_CONFIG");
 const origin=isolatedOrigin(),base=origin+"/v1/projects/"+M04E2B2_PROJECT+"/databases/"+DB+"/documents";
 async function call(url:string,method:"GET"|"POST",signal:AbortSignal,body?:Obj){
  requireValue(isolatedOrigin()===origin,"E2B_EMULATOR_ONLY");
  requireValue(url.startsWith(base)&&new URL(url).origin===origin,"E2B_EMULATOR_ONLY");
  try{
   const r=await fetch(url,{method,signal,redirect:"error",cache:"no-store",
    headers:{Authorization:"Bearer owner",...(body?{"Content-Type":"application/json"}:{})},
    ...(body?{body:JSON.stringify(body)}:{})});
   return await boundedJSON(r);
  }catch(e){if(e instanceof Error&&/^E2B_[A-Z0-9_]+$/.test(e.message))throw e;throw Error("E2B_READ_FAILED");}
 }
 function check(r:Parameters<IndividualInventoryReadTransport["listCollectionIds"]>[0]){
  requireValue(r.scope.projectId===SCOPE.projectId&&r.scope.databaseId===DB,"E2B_DOCUMENT_SCOPE");
  requireValue(r.pageToken===undefined||typeof r.pageToken==="string"&&r.pageToken.length<=16384,"E2B_PAGE_TOKEN");
  return timestamp(r.readTime);
 }
 const transport:IndividualInventoryReadTransport={
  async listCollectionIds(r){
   const readTime=check(r);
   const raw=await call(parentUrl(base,r.parent)+":listCollectionIds","POST",r.signal,{pageSize,readTime,...(r.pageToken?{pageToken:r.pageToken}:{})});
   return normalizePage(raw,"collectionIds",readTime);
  },
  async listDocuments(r){
   const readTime=check(r);
   requireValue(segment(r.collectionId)&&r.showMissing===true,"E2B_DOCUMENT_SCOPE");
   const q=new URLSearchParams({pageSize:String(pageSize),readTime,showMissing:"true"});
   if(r.pageToken)q.set("pageToken",r.pageToken);
   const raw=await call(parentUrl(base,r.parent)+"/"+encodeURIComponent(r.collectionId)+"?"+q,"GET",r.signal);
   return normalizePage(raw,"documents",readTime);
  }
 };
 return {scope:{...SCOPE},transport,
  async acquireSnapshot(){
   const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15000);
   try{
    // Empty fixture collection: if not empty, do not silently use a query
    // response that may contain several different read timestamps.
    const raw=await call(base+":runQuery","POST",controller.signal,{structuredQuery:{from:[{collectionId:"m04e2b2ClockProbe"}],limit:1}});
    requireValue(Array.isArray(raw)&&raw.length>0,"E2B_SNAPSHOT");
    const values:string[]=[];
    for(const row of raw){
     requireValue(plain(row)&&Object.keys(row).every(k=>["readTime","done","skippedResults"].includes(k))&&(row.done===undefined||row.done===true)&&(row.skippedResults===undefined||row.skippedResults===0),"E2B_SNAPSHOT");
     if(row.readTime!==undefined)values.push(timestamp(row.readTime));
     else requireValue(row.done===true,"E2B_SNAPSHOT");
    }
    requireValue(values.length>0&&values.every(t=>t===values[0]),"E2B_SNAPSHOT");
    return values[0];
   }finally{clearTimeout(timer);controller.abort();}
  }
 };
}
