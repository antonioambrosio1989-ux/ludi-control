/** M-FINAL6: trusted operator-side reader only. No commit, write or IAM calls.
 * Exact named database; every list page must carry the Firestore-issued readTime.
 * A snapshot proves what existed at that instant, not that subsequent writes
 * have been fenced. Never accept scope, token or snapshot from a web client.
 */
import type {IndividualInventoryReadTransport} from "./IndividualDeletionInventoryReader";
type Obj=Record<string,unknown>;
const scope={projectId:"ludi-os",databaseId:"default"} as const;
const origin="https://firestore.googleapis.com";
const base=origin+"/v1/projects/ludi-os/databases/default/documents";
function need(v:unknown,code:string):asserts v{if(!v)throw Error(code);}
const plain=(v:unknown):v is Obj=>!!v&&typeof v==="object"&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype;
const segment=(v:unknown):v is string=>typeof v==="string"&&v.length>0&&Buffer.byteLength(v,"utf8")<=1500&&Buffer.from(v,"utf8").toString("utf8")===v&&v!=="."&&v!==".."&&!/[\/\x00-\x1f\x7f]/.test(v);
function timestamp(v:unknown){
 need(typeof v==="string","F6_TIME");
 const m=/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(v);
 need(m&&m[1].slice(0,4)!=="0000","F6_TIME");
 const ms=Date.parse(m[1]+"Z"),fraction=(m[2]??"").padEnd(9,"0");
 need(Number.isFinite(ms)&&new Date(ms).toISOString().slice(0,19)===m[1]&&fraction.endsWith("000"),"F6_TIME");
 return m[1]+"."+fraction+"Z";
}
function parentUrl(parent:string){
 if(parent==="")return base;
 const parts=parent.split("/");
 need(parts.length%2===0&&parts.every(segment),"F6_SCOPE");
 return base+"/"+parts.map(encodeURIComponent).join("/");
}
function page(raw:unknown,key:"collectionIds"|"documents",readTime:string){
 need(plain(raw)&&Object.keys(raw).every(k=>k===key||k==="nextPageToken"),"F6_SCHEMA");
 const rows=raw[key]===undefined?[]:raw[key];
 need(Array.isArray(rows)&&(raw.nextPageToken===undefined||typeof raw.nextPageToken==="string"),"F6_SCHEMA");
 // List responses do not independently echo readTime; this records the
 // exact selector sent and accepted over HTTPS.
 return {readTime,[key]:rows,...(raw.nextPageToken===undefined?{}:{nextPageToken:raw.nextPageToken})};
}
async function boundedJSON(r:Response){
 need(r.ok,"F6_HTTP_"+r.status);
 need(r.body&&/^application\/json(?:\s*;|$)/i.test(r.headers.get("content-type")??""),"F6_SCHEMA");
 const reader=r.body.getReader(),chunks:Uint8Array[]=[];let total=0;
 try{
  for(;;){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;need(total<=16*1024*1024,"F6_LIMIT");chunks.push(value);}
  return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks))) as unknown;
 }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
export function createIndividualProductionRestReader(accessToken:string,pageSize=80,runtime=false){
 need(typeof accessToken==="string"&&accessToken.length>=20&&accessToken.length<=8192&&/^[A-Za-z0-9._~+\/-]+={0,2}$/.test(accessToken),"F6_TOKEN");
 need(Number.isSafeInteger(pageSize)&&pageSize>=1&&pageSize<=100,"F6_LIMIT");
 // CLI execution only: do not accidentally run in an emulator or deployed runtime.
 need(!process.env.FIRESTORE_EMULATOR_HOST&&!process.env.FIREBASE_AUTH_EMULATOR_HOST&&!process.env.K_SERVICE&&!process.env.CLOUD_RUN_JOB&&(!runtime?!process.env.VERCEL:process.env.VERCEL==="1"&&process.env.VERCEL_ENV==="production"&&process.env.NODE_ENV==="production"),"F6_ENVIRONMENT");
 async function call(url:string,method:"GET"|"POST",signal:AbortSignal,body?:Obj){
  need(new URL(url).origin===origin&&url.startsWith(base),"F6_SCOPE");
  // No other POST is available. Firebase OAuth credentials never leave the
  // fixed Google endpoint. Redirects and retries are disabled.
  need(method==="GET"||url.endsWith(":listCollectionIds")||url===base+":runQuery","F6_METHOD");
  const res=await fetch(url,{method,signal:AbortSignal.any([signal,AbortSignal.timeout(30000)]),redirect:"error",cache:"no-store",
   headers:{Authorization:"Bearer "+accessToken,...(body?{"Content-Type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{})});
  return boundedJSON(res);
 }
 function check(r:Parameters<IndividualInventoryReadTransport["listCollectionIds"]>[0]){
  need(r.scope.projectId===scope.projectId&&r.scope.databaseId===scope.databaseId,"F6_SCOPE");
  need(r.pageToken===undefined||typeof r.pageToken==="string"&&r.pageToken.length<=16384,"F6_SCHEMA");
  return timestamp(r.readTime);
 }
 const transport:IndividualInventoryReadTransport={
  async listCollectionIds(r){
   const readTime=check(r);
   return page(await call(parentUrl(r.parent)+":listCollectionIds","POST",r.signal,{pageSize,readTime,...(r.pageToken?{pageToken:r.pageToken}:{})}),"collectionIds",readTime);
  },
  async listDocuments(r){
   const readTime=check(r);
   need(segment(r.collectionId)&&r.showMissing===true,"F6_SCOPE");
   const q=new URLSearchParams({pageSize:String(pageSize),readTime,showMissing:"true"});
   if(r.pageToken)q.set("pageToken",r.pageToken);
   return page(await call(parentUrl(r.parent)+"/"+encodeURIComponent(r.collectionId)+"?"+q,"GET",r.signal),"documents",readTime);
  }
 };
 return {scope:{...scope},transport,async acquireSnapshot(){
  const raw=await call(base+":runQuery","POST",AbortSignal.timeout(30000),{structuredQuery:{from:[{collectionId:"playerCleanupPublicEpoch"}],limit:1}});
  need(Array.isArray(raw)&&raw.length>0,"F6_SNAPSHOT");
  const times:string[]=[];
  for(const item of raw){
   need(plain(item)&&Object.keys(item).every(k=>["document","readTime","done","skippedResults"].includes(k)),"F6_SNAPSHOT");
   if(item.readTime!==undefined)times.push(timestamp(item.readTime));else need(item.done===true,"F6_SNAPSHOT");
  }
  need(times.length>0&&times.every(t=>t===times[0]),"F6_SNAPSHOT");
  return times[0];
 }};
}
