const scope={projectId:"ludi-os",databaseId:"default"};
const prefix="projects/ludi-os/databases/default/documents/";
const base="https://firestore.googleapis.com/v1/"+prefix;
const need=(v,code)=>{if(!v)throw Error(code)};
const plain=v=>v!==null&&typeof v==="object"&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype;
const segment=v=>typeof v==="string"&&v.length>0&&Buffer.byteLength(v,"utf8")<=1500&&Buffer.from(v,"utf8").toString("utf8")===v&&v!=="."&&v!==".."&&!/[\/\x00-\x1f\x7f]/.test(v);
const time=v=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}000Z$/.test(v)&&Number.isFinite(Date.parse(v));
const code=e=>e instanceof Error&&/^(?:F6|E2[AB])_[A-Z0-9_]+$/.test(e.message)?e.message:"F6_RECURSIVE_FAILURE";
const sort=a=>[...a].sort();
export function createRecursiveList(token,runtime=false){
 need(typeof token==="string"&&token.length>=20&&token.length<=8192&&/^[A-Za-z0-9._~+\/-]+={0,2}$/.test(token),"F6_TOKEN");
 need(!process.env.FIRESTORE_EMULATOR_HOST&&!process.env.FIREBASE_AUTH_EMULATOR_HOST&&!process.env.K_SERVICE&&!process.env.CLOUD_RUN_JOB&&(!runtime?!process.env.VERCEL:process.env.VERCEL==="1"&&process.env.VERCEL_ENV==="production"&&process.env.NODE_ENV==="production"),"F6_ENVIRONMENT");
 return async ({collection,recursive,readTime,pageSize,pageToken,signal})=>{
  const parts=collection.split("/");
  need(parts.length%2===1&&parts.every(segment)&&time(readTime)&&typeof recursive==="boolean"&&Number.isInteger(pageSize)&&pageSize>=1&&pageSize<=100,"F6_SCOPE");
  need(pageToken===undefined||typeof pageToken==="string"&&pageToken.length<=16384,"F6_SCHEMA");
  const q=new URLSearchParams({readTime,pageSize:String(pageSize)});
  if(recursive)q.set("recursive","true");
  if(pageToken)q.set("pageToken",pageToken);
  const url=base+parts.map(encodeURIComponent).join("/")+"?"+q;
  const r=await fetch(url,{method:"GET",signal:AbortSignal.any([signal,AbortSignal.timeout(30000)]),redirect:"error",cache:"no-store",headers:{Authorization:"Bearer "+token}});
  need(r.ok,"F6_HTTP_"+r.status);
  need(r.body&&/^application\/json(?:\s*;|$)/i.test(r.headers.get("content-type")??""),"F6_SCHEMA");
  const stream=r.body.getReader(),chunks=[];let bytes=0;
  try{for(;;){const {done,value}=await stream.read();if(done)break;bytes+=value.byteLength;need(bytes<=16*1024*1024,"F6_LIMIT");chunks.push(value);}
   const raw=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks)));
   need(plain(raw)&&Object.keys(raw).every(k=>["documents","nextPageToken"].includes(k)),"F6_SCHEMA");
   return {readTime,documents:raw.documents??[],...(raw.nextPageToken===undefined?{}:{nextPageToken:raw.nextPageToken})};
  }finally{await stream.cancel().catch(()=>{});stream.releaseLock();}
 };
}
async function scan({reader,list,decode,readTime,pageSize,signal,direct,read}){
 const docs=new Map(),real=new Map(),collections=new Map(),parents=new Map(),roots=new Set();
 let pages=0,bytes=0,directDocs=0;
 const budget=()=>need(!signal.aborted&&pages<=50000&&bytes<=128*1024*1024&&docs.size<=30000&&collections.size<=5000,"F6_LIMIT");
 async function all(fetchPage,key,visit){
  const tokens=new Set();let pageToken;
  do{
   pages++;budget();const r=await fetchPage(pageToken);
   need(plain(r)&&r.readTime===readTime&&Object.keys(r).every(k=>[key,"readTime","nextPageToken"].includes(k))&&Array.isArray(r[key]),"F6_PAGE");
   bytes+=Buffer.byteLength(JSON.stringify(r));budget();
   for(const row of r[key]){visit(row);budget();}
   need(r.nextPageToken===undefined||typeof r.nextPageToken==="string"&&r.nextPageToken.length<=16384,"F6_PAGE_TOKEN");
   pageToken=r.nextPageToken||undefined;
   if(pageToken){need(!tokens.has(pageToken),"F6_PAGE_LOOP");tokens.add(pageToken);}
  }while(pageToken);
 }
 const req={scope,readTime,parent:"",signal};
 await all(pageToken=>reader.transport.listCollectionIds({...req,pageToken}),"collectionIds",cid=>{need(segment(cid)&&!roots.has(cid),"F6_ROOT");roots.add(cid);});
 function index(row,root){
  need(plain(row)&&typeof row.name==="string"&&row.name.startsWith(prefix+root+"/"),"F6_DOCUMENT_SCOPE");
  const p=row.name.slice(prefix.length),parts=p.split("/");
  need(parts.length%2===0&&parts.length<=64&&parts.every(segment),"F6_DOCUMENT_SCOPE");
  need(!real.has(p),"F6_RECURSIVE_DUPLICATE");
  const d=decode(row,scope);need(d.path===p&&d.updateTime<=readTime,"F6_DOCUMENT_VERSION");
  real.set(p,d.fingerprint);docs.set(p,row);
  for(let i=0;i<parts.length;i+=2){
   const parent=parts.slice(0,i).join("/"),cid=parts[i],collection=parts.slice(0,i+1).join("/"),doc=parts.slice(0,i+2).join("/");
   if(!parents.has(parent))parents.set(parent,new Set());parents.get(parent).add(cid);
   if(!collections.has(collection))collections.set(collection,new Set());collections.get(collection).add(doc);
   if(!docs.has(doc))docs.set(doc,{name:prefix+doc});
  }
 }
 const parallel=async (items,fn)=>{for(let n=0;n<items.length;n+=8)await Promise.all(items.slice(n,n+8).map(fn));};
 const rootList=sort(roots);
 await parallel(rootList,async root=>{
  await all(pageToken=>list({collection:root,recursive:true,readTime,pageSize,pageToken,signal}),"documents",row=>index(row,root));
  need(collections.has(root),"F6_EMPTY_ROOT");
 });
 if(direct){
  // Independent nonrecursive listing validates every collection discovered by the
  // recursive scan, including absence of ancestor placeholders from actual rows.
  await parallel(sort(collections.keys()),async collection=>{
   const expected=new Set([...collections.get(collection)].filter(p=>real.has(p))),seen=new Set();
   await all(pageToken=>list({collection,recursive:false,readTime,pageSize,pageToken,signal}),"documents",row=>{
    const d=decode(row,scope);
    need(expected.has(d.path)&&!seen.has(d.path)&&d.fingerprint===real.get(d.path)&&d.updateTime<=readTime,"F6_DIRECT_DIVERGENCE");
    seen.add(d.path);directDocs++;
   });
   need(seen.size===expected.size,"F6_DIRECT_DIVERGENCE");
  });
  // Collection IDs are independently checked for roots and all parents with
  // inferred children (including missing ancestors).
  await parallel(["",...sort([...parents.keys()].filter(p=>p!==""))],async parent=>{
   const expected=parent===""?roots:parents.get(parent),seen=new Set();
   await all(pageToken=>reader.transport.listCollectionIds({scope,readTime,parent,signal,pageToken}),"collectionIds",cid=>{
    need(expected.has(cid)&&!seen.has(cid),"F6_COLLECTION_DIVERGENCE");seen.add(cid);
   });
   need(seen.size===expected.size,"F6_COLLECTION_DIVERGENCE");
  });
 }
 // Reconstruct ancestors only from existing descendant paths. Actual rows
 // always win over inferred placeholders; no duplicate real rows are accepted.
 const transport={
  async listCollectionIds(r){need(r.readTime===readTime&&!r.pageToken,"F6_PAGE");return {readTime,collectionIds:sort(parents.get(r.parent)??[])};},
  async listDocuments(r){need(r.readTime===readTime&&!r.pageToken&&r.showMissing===true,"F6_PAGE");return {readTime,documents:sort(collections.get(r.parent?r.parent+"/"+r.collectionId:r.collectionId)??[]).map(p=>docs.get(p))};}
 };
 const i=await read(scope,readTime,transport,{parallelParents:10,timeoutMs:60000});
 need(i.status==="INVENTORY_LOCAL_COMPLETE","F6_RECONSTRUCTION");
 need(i.documents.length===real.size&&i.missingAncestors.length===docs.size-real.size&&i.collections.length===collections.size,"F6_RECONSTRUCTION");
 return {inventory:i,pages,bytes,directDocs,rootCount:roots.size};
}
export async function verifyRecursiveSnapshot({reader,list,read,decode,readTime,onAttempt=()=>{},timeoutMs=480000}){
 const attempts=[],signal=AbortSignal.timeout(timeoutMs);
 try{
  need(reader.scope.projectId===scope.projectId&&reader.scope.databaseId===scope.databaseId&&time(readTime),"F6_SCOPE");
  let previous;
  for(const [pageSize,direct] of [[80,false],[53,true]]){
   onAttempt({pageSize,direct});
   const result=await scan({reader,list,read,decode,readTime,pageSize,signal,direct});
   const i=result.inventory;
   attempts.push({pageSize,direct,pages:result.pages,bytes:result.bytes,directDocuments:result.directDocs,rootCollections:result.rootCount,documents:i.documents.length,collections:i.collections.length,missingAncestors:i.missingAncestors.length,fingerprint:i.inventoryFingerprint});
   if(previous)need(previous.inventoryFingerprint===i.inventoryFingerprint&&previous.documentsFingerprint===i.documentsFingerprint&&previous.readTime===i.readTime&&result.directDocs===i.documents.length,"F6_SNAPSHOT_DIVERGENCE");
   previous=i;
  }
  return {status:"VERIFIED",inventory:previous,attempts};
 }catch(e){return {status:"REVIEW",reason:code(e),attempts};}
}
