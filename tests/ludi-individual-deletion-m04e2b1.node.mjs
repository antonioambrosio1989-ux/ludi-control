import test from "node:test";
import assert from "node:assert/strict";
import {registerHooks} from "node:module";
registerHooks({resolve(s,c,n){if((c.parentURL?.endsWith("IndividualDeletionInventoryReader.ts")||c.parentURL?.endsWith("IndividualDeletionFirestoreCodec.ts"))&&s.startsWith(".")&&!s.endsWith(".ts"))return n(s+".ts",c);return n(s,c);}});
const {readIndividualFirestoreInventory:read}=await import("../src/services/player/IndividualDeletionInventoryReader.ts");
const scope={projectId:"demo-ludi",databaseId:"(default)"},time="2026-12-24T00:00:00.123456000Z",prefix="projects/demo-ludi/databases/(default)/documents/";
const doc=(path,fields={},updateTime="2026-12-23T00:00:00.123456Z")=>({name:prefix+path,fields,createTime:"2026-12-22T00:00:00Z",updateTime});
function transport(){
 const calls=[];
 const c={"":[["players","missing"],["unknown"]],"missing/ghost":[["children"]],"players/p":[["versions"]]};
 const d={players:[[doc("players/p",{name:{stringValue:"Player"}})],[]],missing:[[{name:prefix+"missing/ghost"}]],unknown:[[doc("unknown/x",{opaque:{bytesValue:"YQ=="}})]],"missing/ghost/children":[[doc("missing/ghost/children/sub")]],"players/p/versions":[[doc("players/p/versions/1")]]};
 function page(req,key,all){
  calls.push(req);assert.equal(req.readTime,time);assert.deepEqual(req.scope,scope);
  const i=req.pageToken?Number(req.pageToken):0;
  return {readTime:time,[key]:all[i]??[],...(i+1<all.length?{nextPageToken:String(i+1)}:{})};
 }
 return {calls,listCollectionIds:async r=>page(r,"collectionIds",c[r.parent]??[[]]),listDocuments:async r=>{assert.equal(r.showMissing,true);return page(r,"documents",d[r.parent?r.parent+"/"+r.collectionId:r.collectionId]??[[]]);}};
}
const run=(t=transport(),opts)=>read(scope,time,t,opts);
const review=async(t,reason,opts)=>{const r=await run(t,opts);assert.equal(r.status,"REVIEW");assert.equal(r.reason,reason);assert.deepEqual(r.documents,[]);assert.deepEqual(r.collections,[]);assert.equal(r.productionWriteAuthorized,false);};
test("radice, paginazione, versioni, collezioni sconosciute e antenati mancanti",async()=>{
 const t=transport(),r=await run(t);
 assert.equal(r.status,"INVENTORY_LOCAL_COMPLETE");assert.deepEqual(r.documents.map(x=>x.path),["missing/ghost/children/sub","players/p","players/p/versions/1","unknown/x"]);
 assert.deepEqual(r.missingAncestors,["missing/ghost"]);assert.deepEqual(r.opaquePaths,["unknown/x"]);assert.equal(r.collections.length,5);
 assert.equal(r.productionWriteAuthorized,false);assert.equal(r.transportVerificationRequired,true);
 assert.ok(t.calls.every(c=>c.signal.aborted));
});
test("ordine pagine diverso non cambia impronta",async()=>{
 const t=transport(),base=await run(t),f=t.listCollectionIds;
 t.listCollectionIds=async r=>{if(r.parent==="")return {readTime:time,collectionIds:["unknown","missing","players"]};return f(r);};
 const next=await run(t);assert.equal(next.inventoryFingerprint,base.inventoryFingerprint);
});
test("snapshot diverso a meta scansione blocca tutto",async()=>{const t=transport(),f=t.listDocuments;t.listDocuments=async r=>({...await f(r),readTime:"2026-12-24T00:00:01Z"});await review(t,"E2B_SNAPSHOT");});
test("pagina ripetuta o token ciclico",async()=>{const t=transport();t.listCollectionIds=async()=>({readTime:time,collectionIds:[],nextPageToken:"loop"});await review(t,"E2B_PAGE_LOOP");});
test("duplicato collezione",async()=>{const t=transport();t.listCollectionIds=async()=>({readTime:time,collectionIds:["a","a"]});await review(t,"E2B_DUPLICATE_COLLECTION");});
test("duplicato documento",async()=>{const t=transport();t.listDocuments=async r=>({readTime:time,documents:[doc(r.collectionId+"/x"),doc(r.collectionId+"/x")]});await review(t,"E2B_DUPLICATE_OR_PATH");});
test("documento estraneo o discendente non diretto",async()=>{for(const path of ["other/x","players/x/sub/y"]){const t=transport();t.listDocuments=async()=>({readTime:time,documents:[doc(path)]});await review(t,path==="other/x"?"E2B_DOCUMENT_SCOPE":"E2B_DUPLICATE_OR_PATH");}});
test("versione successiva snapshot e antenato malformato",async()=>{for(const row of [doc("players/x",{},"2026-12-25T00:00:00Z"),{name:prefix+"players/x",fields:{}}]){const t=transport();t.listDocuments=async()=>({readTime:time,documents:[row]});await review(t,row.updateTime?"E2B_VERSION":"E2B_PAGE_SCHEMA");}});
test("limiti di pagine, documenti, byte e profondita",async()=>{for(const opts of [{maxPages:1},{maxDocuments:1},{maxBytes:10}])await review(transport(),"E2B_LIMIT",opts);await review(transport(),"E2B_DEPTH",{maxDepth:1});});
test("errore rete non diffonde dati o dettagli, timeout non attende trasporto bloccato",async()=>{const t=transport();t.listDocuments=async()=>{throw Error("secret payload");};await review(t,"E2B_READ_FAILED");const u=transport();u.listDocuments=()=>new Promise(()=>{});await review(u,"E2B_TIMEOUT",{timeoutMs:20});});
test("tipo Firestore sconosciuto o perdita di metadati",async()=>{const t=transport();t.listDocuments=async()=>({readTime:time,documents:[doc("players/x",{x:{unrecognizedValue:"a"}})]});await review(t,"E2A_UNSUPPORTED_TYPE");});
test("database vuoto e timestamp non valido",async()=>{const t=transport();t.listCollectionIds=async()=>({readTime:time,collectionIds:[]});const r=await run(t);assert.equal(r.status,"INVENTORY_LOCAL_COMPLETE");assert.equal(r.documents.length,0);assert.equal((await read(scope,"2026-02-30T00:00:00Z",t)).reason,"E2B_TIME");});
