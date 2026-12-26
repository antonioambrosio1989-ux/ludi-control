import test from "node:test";
import assert from "node:assert/strict";
import {registerHooks} from "node:module";
registerHooks({resolve(s,c,n){if(c.parentURL?.includes("/IndividualDeletion")&&s.startsWith(".")&&!s.endsWith(".ts"))return n(s+".ts",c);return n(s,c);}});
const {createIndividualProductionRestReader:create}=await import("../src/services/player/IndividualDeletionProductionRestReader.ts");
const {readIndividualFirestoreInventory:read}=await import("../src/services/player/IndividualDeletionInventoryReader.ts");
const {decodeIndividualFirestoreDocument:decode,fingerprintIndividualFirestoreInventory:fingerprint,projectIndividualFirestoreChanges:project}=await import("../src/services/player/IndividualDeletionFirestoreCodec.ts");
const t="2026-12-25T20:00:00.123456000Z",scope={projectId:"ludi-os",databaseId:"default"},prefix="projects/ludi-os/databases/default/documents/",base="https://firestore.googleapis.com/v1/"+prefix.slice(0,-1);
const doc=p=>({name:prefix+p,fields:{},createTime:"2026-12-24T00:00:00Z",updateTime:"2026-12-24T00:00:00Z"});
test("ID esatti: spazi iniziali/finali e Unicode senza normalizzazione; URL codificato",async()=>{
 const original=globalThis.fetch,ids=["a"," a","a ","é","e\u0301"," %?# "],seen=[];
 globalThis.fetch=async(u,o)=>{
  if(u===base+":listCollectionIds")return Response.json({collectionIds:["players"]});
  if(u.startsWith(base+"/players?"))return Response.json({documents:ids.map(x=>doc("players/"+x))});
  assert.equal(o.method,"POST");assert.ok(u.endsWith(":listCollectionIds"));
  seen.push(u);return Response.json({});
 };
 try{
  const a=create("synthetic-token-not-real-123");
  const result=await read(scope,t,a.transport,{parallelParents:4});
  assert.equal(result.status,"INVENTORY_LOCAL_COMPLETE",JSON.stringify(result));
  assert.deepEqual(result.documents.map(x=>x.path).sort(),ids.map(x=>"players/"+x).sort());
  assert.deepEqual(seen.sort(),ids.map(x=>base+"/players/"+encodeURIComponent(x)+":listCollectionIds").sort());
  assert.equal(new Set(result.documents.map(x=>x.fingerprint)).size,ids.length);
 }finally{globalThis.fetch=original;}
});
test("distinzione percorso non diretto, ID non supportato e duplicato; nessun risultato parziale",async()=>{
 for(const [ids,reason] of [[["a","a"],"DUPLICATE_DOCUMENT"],[["a/b/c"],"NON_DIRECT_DOCUMENT"],[[""],"EMPTY_DOCUMENT_ID"],[["\u0000"],"UNSUPPORTED_DOCUMENT_ID"],[["x".repeat(1501)],"UNSUPPORTED_DOCUMENT_ID"]]){
  const r=await read(scope,t,{listCollectionIds:async()=>({readTime:t,collectionIds:["players"]}),listDocuments:async()=>({readTime:t,documents:ids.map(x=>doc("players/"+x))})});
  assert.equal(r.status,"REVIEW");assert.equal(r.reason,"E2B_DUPLICATE_OR_PATH");assert.equal(r.diagnostic,reason);assert.deepEqual(r.documents,[]);
 }
});
test("duplicato su pagine distinte non deduplicato",async()=>{
 const r=await read(scope,t,{listCollectionIds:async()=>({readTime:t,collectionIds:["players"]}),listDocuments:async q=>({readTime:t,documents:[doc("players/a")],...(q.pageToken?{}:{nextPageToken:"2"})})});
 assert.equal(r.diagnostic,"DUPLICATE_DOCUMENT");assert.deepEqual(r.documents,[]);
});
test("l'inventario accetta ID con spazi ma la proiezione di scrittura resta bloccata",()=>{
 const d=decode(doc("players/ a "),scope);
 assert.equal(d.path,"players/ a ");
 const p=project(scope,[d],[{path:d.path,before:d.data,after:null}],"archive",fingerprint(scope,[d]));
 assert.equal(p.status,"REVIEW");assert.deepEqual(p.writes,[]);
});
