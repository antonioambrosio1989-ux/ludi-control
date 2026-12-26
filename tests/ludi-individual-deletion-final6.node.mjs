import test from "node:test";
import assert from "node:assert/strict";
import {registerHooks} from "node:module";
registerHooks({resolve(s,c,n){if(c.parentURL?.includes("/IndividualDeletion")&&s.startsWith(".")&&!s.endsWith(".ts"))return n(s+".ts",c);return n(s,c);}});
const {createIndividualProductionRestReader:create}=await import("../src/services/player/IndividualDeletionProductionRestReader.ts");
const {readIndividualFirestoreInventory:read}=await import("../src/services/player/IndividualDeletionInventoryReader.ts");
const t="2026-12-25T20:00:00.123456000Z",base="https://firestore.googleapis.com/v1/projects/ludi-os/databases/default/documents",scope={projectId:"ludi-os",databaseId:"default"};
const token="synthetic-fake-token-not-real";
const doc=p=>({name:base.replace("https://firestore.googleapis.com/v1/","")+"/"+p,fields:{},createTime:"2026-12-24T00:00:00Z",updateTime:"2026-12-24T00:00:00Z"});
async function mock(fn,run){const original=globalThis.fetch;globalThis.fetch=fn;try{return await run();}finally{globalThis.fetch=original;}}
test("snapshot, paginazione, antenato assente, stessi risultati in parallelo",async()=>{
 let active=0,peak=0,calls=0;
 await mock(async(u,o)=>{
  calls++;assert.equal(o.redirect,"error");assert.equal(o.headers.Authorization,"Bearer "+token);
  const url=new URL(u);assert.equal(url.origin,"https://firestore.googleapis.com");
  if(u===base+":runQuery"){assert.equal(o.method,"POST");return Response.json([{readTime:t}]);}
  active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,3));active--;
  if(u.endsWith(":listCollectionIds")){
   assert.equal(o.method,"POST");const b=JSON.parse(o.body);assert.equal(b.readTime,t);
   const p=u.slice(base.length,-":listCollectionIds".length);
   return Response.json(p===""?{collectionIds:["players","ghost"]}:p==="/ghost/missing"?{collectionIds:["nested"]}:{});
  }
  assert.equal(o.method,"GET");assert.equal(url.searchParams.get("readTime"),t);assert.equal(url.searchParams.get("showMissing"),"true");
  const p=url.pathname.split("/documents/")[1];
  if(p==="players")return Response.json(url.searchParams.has("pageToken")?{documents:[doc("players/b")]}:{documents:[doc("players/a")],nextPageToken:"2"});
  if(p==="ghost")return Response.json({documents:[{name:doc("ghost/missing").name}]});
  if(p==="ghost/missing/nested")return Response.json({documents:[doc("ghost/missing/nested/p")]});
  throw Error("unexpected");
 },async()=>{
  const r=create(token);assert.equal(await r.acquireSnapshot(),t);
  const a=await read(scope,t,r.transport);const b=await read(scope,t,r.transport,{parallelParents:4});
  assert.equal(a.status,"INVENTORY_LOCAL_COMPLETE");assert.equal(b.status,a.status);assert.equal(b.inventoryFingerprint,a.inventoryFingerprint);
  assert.deepEqual(b.missingAncestors,["ghost/missing"]);assert.equal(b.documents.length,3);assert.ok(peak>1);assert.ok(calls>10);assert.equal(b.productionWriteAuthorized,false);
 });
});
test("scope diverso, microsecondi non validi, segmenti pericolosi: nessuna chiamata",async()=>{
 await mock(()=>{throw Error("unexpected call");},async()=>{const r=create(token),q={scope,readTime:t,parent:"",signal:new AbortController().signal};
  await assert.rejects(r.transport.listCollectionIds({...q,scope:{...scope,databaseId:"(default)"}}),/F6_SCOPE/);
  await assert.rejects(r.transport.listCollectionIds({...q,readTime:"2026-12-25T20:00:00.123456789Z"}),/F6_TIME/);
  await assert.rejects(r.transport.listCollectionIds({...q,parent:"a/.."}),/F6_SCOPE/);
 });
});
test("HTTP, risposta malformata e snapshot divergente bloccano",async()=>{
 const q={scope,readTime:t,parent:"",signal:new AbortController().signal};
 await mock(async()=>new Response("",{status:403}),async()=>assert.rejects(create(token).transport.listCollectionIds(q),/F6_HTTP_403/));
 await mock(async()=>Response.json({collectionIds:null}),async()=>assert.rejects(create(token).transport.listCollectionIds(q),/F6_SCHEMA/));
 await mock(async()=>Response.json([{readTime:t},{readTime:"2026-12-25T20:00:01Z"}]),async()=>assert.rejects(create(token).acquireSnapshot(),/F6_SNAPSHOT/));
});
test("errore in una pagina parallela: nessun inventario parziale",async()=>{
 await mock(async(u)=>u.endsWith(":listCollectionIds")?Response.json({collectionIds:["players"]}):new Response("",{status:503}),async()=>{
  const r=await read(scope,t,create(token).transport,{parallelParents:4});assert.equal(r.status,"REVIEW");assert.deepEqual(r.documents,[]);assert.equal(r.productionWriteAuthorized,false);
 });
});
