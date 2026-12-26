import test from "node:test";
import assert from "node:assert/strict";
import {registerHooks} from "node:module";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {verifyRecursiveSnapshot,createRecursiveList} from "../src/server/player/IndividualDeletionRecursiveSnapshot.mjs";
registerHooks({resolve(s,c,n){if(c.parentURL?.includes("/IndividualDeletion")&&s.startsWith(".")&&!s.endsWith(".ts"))return n(s+".ts",c);return n(s,c);}});
const load=n=>import(pathToFileURL(resolve("src/services/player",n+".ts")).href);
const {readIndividualFirestoreInventory:read}=await load("IndividualDeletionInventoryReader");
const {decodeIndividualFirestoreDocument:decode}=await load("IndividualDeletionFirestoreCodec");
const scope={projectId:"ludi-os",databaseId:"default"},readTime="2026-12-25T21:58:29.606292000Z",prefix="projects/ludi-os/databases/default/documents/";
const doc=(p,n="1")=>({name:prefix+p,fields:{x:{integerValue:n}},createTime:"2026-12-24T00:00:00Z",updateTime:"2026-12-24T00:00:00Z"});
const rows=[doc("r/ missing /nested/a"),doc("r/real/nested/b"),doc("r/real"),doc("r/other"),doc("s/z")];
function fixture(mutate=()=>{}){
 const reqs=[];
 const reader={scope,transport:{async listCollectionIds(r){assert.equal(r.readTime,readTime);assert.deepEqual(r.scope,scope);let ids=r.parent===""?["r","s"]:["r/ missing ","r/real"].includes(r.parent)?["nested"]:[];const out={readTime,collectionIds:ids};mutate("ids",r,out);return out;}}};
 const list=async r=>{assert.equal(r.readTime,readTime);reqs.push(r);const p=prefix+r.collection+"/";const hits=rows.filter(d=>d.name.startsWith(p)&&(r.recursive||!d.name.slice(p.length).includes("/")));const out={readTime,documents:r.pageToken?hits.slice(2):hits.slice(0,2),...(!r.pageToken&&hits.length>2?{nextPageToken:"next"}:{})};mutate("list",r,out);return out;};
 return {reader,list,decode,read,readTime,reqs};
}
test("ricorsivo: sostituisce antenato inferito con documento reale, conserva quello mancante, doppia scansione e controllo diretto",async()=>{
 const f=fixture(),v=await verifyRecursiveSnapshot(f);
 assert.equal(v.status,"VERIFIED",JSON.stringify(v.attempts));assert.equal(v.inventory.documents.length,5);assert.deepEqual(v.inventory.missingAncestors,["r/ missing "]);assert.deepEqual(v.inventory.collections,["r","r/ missing /nested","r/real/nested","s"]);assert.equal(v.attempts[1].directDocuments,5);assert.equal(v.inventory.productionWriteAuthorized,false);
 assert.ok(f.reqs.some(x=>x.recursive&&x.pageToken));assert.ok(f.reqs.some(x=>!x.recursive&&x.collection==="r/ missing /nested"));
});
test("duplicato reale, anche identico, bloccato",async()=>{const v=await verifyRecursiveSnapshot(fixture((k,r,o)=>{if(k==="list"&&r.recursive&&r.collection==="r"&&r.pageToken)o.documents.push(rows[0]);}));assert.equal(v.reason,"F6_RECURSIVE_DUPLICATE");assert.equal(v.inventory,undefined);});
test("segnaposto ricevuto da API ricorsiva bloccato",async()=>{const v=await verifyRecursiveSnapshot(fixture((k,r,o)=>{if(k==="list"&&r.recursive)o.documents=[{name:prefix+"r/ghost"}];}));assert.equal(v.status,"REVIEW");});
test("lettura diretta diverge: nessun inventario",async()=>{const v=await verifyRecursiveSnapshot(fixture((k,r,o)=>{if(k==="list"&&!r.recursive&&r.collection==="r")o.documents=o.documents.slice(1);}));assert.equal(v.reason,"F6_DIRECT_DIVERGENCE");assert.equal(v.inventory,undefined);});
test("due inventari divergenti anche quando il controllo diretto conferma il secondo",async()=>{const v=await verifyRecursiveSnapshot(fixture((k,r,o)=>{if(k==="list"&&r.pageSize===53)o.documents=o.documents.map(d=>d.name===rows[4].name?doc("s/z","2"):d);}));assert.equal(v.reason,"F6_SNAPSHOT_DIVERGENCE");});
test("collezione figlia non prevista e risposta snapshot divergente bloccate",async()=>{let v=await verifyRecursiveSnapshot(fixture((k,r,o)=>{if(k==="ids"&&r.parent==="r/real")o.collectionIds.push("unknown");}));assert.equal(v.reason,"F6_COLLECTION_DIVERGENCE");v=await verifyRecursiveSnapshot(fixture((k,r,o)=>{if(k==="list")o.readTime="wrong";}));assert.equal(v.reason,"F6_PAGE");});
test("REST GET fisso, recursive senza showMissing, ID esatto e nessuna scrittura",async()=>{
 const old=globalThis.fetch;try{
 const requests=[];globalThis.fetch=async (u,o)=>{requests.push([new URL(u),o]);return Response.json({documents:[]});};
 const list=createRecursiveList("synthetic-token-not-real-000");
 const params={collection:"r/ missing /nested",readTime,pageSize:53,signal:new AbortController().signal};
 await list({...params,recursive:true});await list({...params,recursive:false});
 assert.equal(requests.length,2);
 for(const [u,o] of requests){assert.equal(u.origin,"https://firestore.googleapis.com");assert.match(u.pathname,/r\/%20missing%20\/nested$/);assert.equal(u.searchParams.get("readTime"),readTime);assert.equal(u.searchParams.has("showMissing"),false);assert.equal(o.method,"GET");assert.equal(o.redirect,"error");}
 assert.equal(requests[0][0].searchParams.get("recursive"),"true");assert.equal(requests[1][0].searchParams.has("recursive"),false);
 await assert.rejects(list({...params,recursive:true,collection:"r/../nested"}),/F6_SCOPE/);assert.equal(requests.length,2);
 }finally{globalThis.fetch=old;}
});
