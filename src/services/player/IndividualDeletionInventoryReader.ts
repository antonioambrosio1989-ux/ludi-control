/** M04E2B1: server-internal, read-only traversal with an injected transport.
 * Contract: each page MUST actually be read at the requested Firestore snapshot.
 * This module cannot authenticate a transport or create a snapshot itself.
 * Never accept a transport, scope or readTime from a deletion UI.
 */
import {createHash} from "node:crypto";
import {decodeIndividualFirestoreDocument,fingerprintIndividualFirestoreInventory,M04E2A_NATIVE_TAG} from "./IndividualDeletionFirestoreCodec";

type Scope={projectId:string;databaseId:string};
type Doc=ReturnType<typeof decodeIndividualFirestoreDocument>;
type Obj=Record<string,unknown>;
type Request={scope:Scope;readTime:string;parent:string;pageToken?:string;signal:AbortSignal};
type DocumentRequest=Request&{collectionId:string;showMissing:true};
export type IndividualInventoryReadTransport={
 listCollectionIds(request:Request):Promise<unknown>;
 listDocuments(request:DocumentRequest):Promise<unknown>;
};
type Limits={maxDocuments:number;maxCollections:number;maxPages:number;maxDepth:number;maxBytes:number;timeoutMs:number;parallelParents:number};
const defaults:Limits={maxDocuments:30000,maxCollections:5000,maxPages:50000,maxDepth:32,maxBytes:128*1024*1024,timeoutMs:120000,parallelParents:1};
const ceilings:Limits={...defaults,timeoutMs:600000,parallelParents:12};
const noWrite={productionWriteAuthorized:false,deletionAuthorized:false,restoreAuthorized:false,internalOnly:true,transportVerificationRequired:true} as const;
function need(v:unknown,code:string):asserts v{if(!v)throw Error(code);}
const plain=(v:unknown):v is Obj=>!!v&&typeof v==="object"&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null);
const segment=(v:unknown):v is string=>typeof v==="string"&&v.length>0&&Buffer.byteLength(v,"utf8")<=1500&&Buffer.from(v,"utf8").toString("utf8")===v&&!v.includes("/")&&v!=="."&&v!==".."&&!/[\x00-\x1f\x7f]/.test(v);
function time(v:unknown):string{
 need(typeof v==="string","E2B_TIME");
 const m=/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(v);
 need(m&&m[1].slice(0,4)!=="0000","E2B_TIME");
 const sec=Date.parse(m[1]+"Z");
 need(Number.isFinite(sec)&&new Date(sec).toISOString().slice(0,19)===m[1],"E2B_TIME");
 return m[1]+"."+(m[2]??"").padEnd(9,"0")+"Z";
}
function schema(v:Obj,required:string[],optional:string[]=[]){
 need(required.every(k=>Object.hasOwn(v,k))&&Object.keys(v).every(k=>required.includes(k)||optional.includes(k)),"E2B_PAGE_SCHEMA");
}
function hasBytes(v:unknown):boolean{
 if(Array.isArray(v))return v.some(hasBytes);
 return plain(v)&&(v[M04E2A_NATIVE_TAG]==="bytes"||Object.values(v).some(hasBytes));
}
const byText=(a:string,b:string)=>a<b?-1:a>b?1:0;
/** All ancestors including missing documents are traversed. A failed page,
 * pagination loop, limit or malformed document returns NO partial inventory.
 * Scope covers the entire database, not just known application collections.
 * Completion here is conditional on the trusted transport contract, not
 * production authorization or evidence of deletion eligibility.
 */
export async function readIndividualFirestoreInventory(
 scopeInput:Scope,readTimeInput:string,transport:IndividualInventoryReadTransport,options:Partial<Limits>={}
){
 const docs:Doc[]=[],missing:string[]=[],collections:string[]=[],opaquePaths:string[]=[];
 let pages=0,bytes=0;
 let diagnostic:string|undefined;
 const controller=new AbortController();
 let timer:ReturnType<typeof setTimeout>|undefined;
 try{
  need(segment(scopeInput?.projectId)&&segment(scopeInput?.databaseId)&&scopeInput.projectId===scopeInput.projectId.trim()&&scopeInput.databaseId===scopeInput.databaseId.trim(),"E2B_SCOPE");
  const scope={projectId:scopeInput.projectId,databaseId:scopeInput.databaseId};
  const readTime=time(readTimeInput),prefix="projects/"+scope.projectId+"/databases/"+scope.databaseId+"/documents/";
  const limits={...defaults,...options};
  for(const k of Object.keys(defaults) as (keyof Limits)[]){
   need(Number.isSafeInteger(limits[k])&&limits[k]>0&&limits[k]<=ceilings[k],"E2B_LIMIT_CONFIG");
  }
  const deadline=new Promise<never>((_,reject)=>{
   // The promise is raced with every transport call; only one timer per scan.
   timer=setTimeout(()=>{controller.abort();reject(Error("E2B_TIMEOUT"));},limits.timeoutMs);
  });
  const docPaths=new Set<string>(),collectionPaths=new Set<string>();
  const parents:string[]=[""];
  function budget(){
   need(!controller.signal.aborted,"E2B_TIMEOUT");
   need(pages<=limits.maxPages&&bytes<=limits.maxBytes&&docPaths.size<=limits.maxDocuments&&collectionPaths.size<=limits.maxCollections,"E2B_LIMIT");
  }
  async function walkPages(parent:string,kind:"collections"|"documents",visit:(row:unknown)=>void,collectionId?:string){
   const tokens=new Set<string>();let pageToken:string|undefined;
   do{
    pages++;budget();
    const req:Request={scope:{...scope},readTime,parent,pageToken,signal:controller.signal};
    const raw=await Promise.race([deadline,kind==="collections"?transport.listCollectionIds(req):transport.listDocuments({...req,collectionId:collectionId!,showMissing:true})]);
    need(plain(raw),"E2B_PAGE_SCHEMA");
    const key=kind==="collections"?"collectionIds":"documents";
    schema(raw,["readTime",key],["nextPageToken"]);
    need(time(raw.readTime)===readTime,"E2B_SNAPSHOT");
    const rows=raw[key];
    need(Array.isArray(rows),"E2B_PAGE_SCHEMA");
    bytes+=Buffer.byteLength(JSON.stringify(raw),"utf8");budget();
    for(const row of rows){visit(row);budget();}
    const next=raw.nextPageToken;
    need(next===undefined||typeof next==="string"&&next.length<=16384,"E2B_PAGE_TOKEN");
    pageToken=typeof next==="string"&&next.length?next:undefined;
    if(pageToken){need(!tokens.has(pageToken),"E2B_PAGE_LOOP");tokens.add(pageToken);}
   }while(pageToken);
  }
  async function walkParent(parent:string){
   const ids:string[]=[];
   await walkPages(parent,"collections",row=>{
    need(segment(row),"E2B_COLLECTION");
    const path=parent?parent+"/"+row:row;
    need(!collectionPaths.has(path),"E2B_DUPLICATE_COLLECTION");
    need(path.split("/").length<=limits.maxDepth*2-1,"E2B_DEPTH");
    collectionPaths.add(path);collections.push(path);ids.push(row);
   });
   for(const cid of ids){
    const collection=parent?parent+"/"+cid:cid;
    await walkPages(parent,"documents",row=>{
     need(plain(row)&&typeof row.name==="string"&&row.name.startsWith(prefix+collection+"/"),"E2B_DOCUMENT_SCOPE");
     const path=row.name.slice(prefix.length),id=path.slice(collection.length+1);
     // Compute while id is known to be a string: the predicate's false
     // branch otherwise narrows an already-string value to never in TypeScript.
     const invalidIdDiagnostic=id.includes("/")?"NON_DIRECT_DOCUMENT":id.length===0?"EMPTY_DOCUMENT_ID":"UNSUPPORTED_DOCUMENT_ID";
     if(!segment(id)){
      diagnostic=invalidIdDiagnostic;
      throw Error("E2B_DUPLICATE_OR_PATH");
     }
     if(docPaths.has(path)){
      diagnostic="DUPLICATE_DOCUMENT";
      throw Error("E2B_DUPLICATE_OR_PATH");
     }
     docPaths.add(path);parents.push(path);
     if(!Object.hasOwn(row,"createTime")&&!Object.hasOwn(row,"updateTime")){
      schema(row,["name"]);missing.push(path);return;
     }
     const doc=decodeIndividualFirestoreDocument(row,scope);
     need(doc.path===path&&doc.updateTime<=readTime,"E2B_VERSION");
     docs.push(doc);if(hasBytes(doc.data))opaquePaths.push(path);
    },cid);
   }
  }
  // Breadth-first waves. Keep page traversal sequential within each parent,
  // bound total concurrency and keep every page at the same readTime.
  for(let i=0;i<parents.length;){
   const wave=parents.slice(i,i+limits.parallelParents);
   await Promise.all(wave.map(walkParent));
   i+=wave.length;
  }
  docs.sort((a,b)=>byText(a.path,b.path));missing.sort(byText);collections.sort(byText);opaquePaths.sort(byText);
  const documentsFingerprint=fingerprintIndividualFirestoreInventory(scope,docs);
  const inventoryFingerprint=createHash("sha256").update(JSON.stringify({scope,documentsFingerprint,missing,collections})).digest("hex");
  return {status:"INVENTORY_LOCAL_COMPLETE" as const,scope,readTime,documents:docs,missingAncestors:missing,collections,opaquePaths,documentsFingerprint,inventoryFingerprint,
   pages,bytes,...noWrite};
 }catch(err){
  return {status:"REVIEW" as const,reason:err instanceof Error&&/^E2[AB]_[A-Z0-9_]+$/.test(err.message)?err.message:"E2B_READ_FAILED",documents:[],missingAncestors:[],collections:[],opaquePaths:[],...(diagnostic?{diagnostic}:{}),...noWrite};
 }finally{if(timer!==undefined)clearTimeout(timer);controller.abort();}
}
