import test from "node:test";
import assert from "node:assert/strict";
import {registerHooks} from "node:module";
registerHooks({resolve(s,c,n){if((c.parentURL?.endsWith("IndividualDeletionInventoryReader.ts")||c.parentURL?.endsWith("IndividualDeletionEmulatorGrpcReader.ts")||c.parentURL?.endsWith("IndividualDeletionFirestoreCodec.ts"))&&s.startsWith(".")&&!s.endsWith(".ts"))return n(s+".ts",c);return n(s,c);}});
const {individualGrpcReadTime:time,individualGrpcDocumentToRest:convert,createIndividualGrpcListingTransport:create}=await import("../src/services/player/IndividualDeletionEmulatorGrpcReader.ts");
const {readIndividualFirestoreInventory:read}=await import("../src/services/player/IndividualDeletionInventoryReader.ts");
const {decodeIndividualFirestoreDocument:decode}=await import("../src/services/player/IndividualDeletionFirestoreCodec.ts");
const project="demo-ludi-individual-m04e2b2",scope={projectId:project,databaseId:"(default)"},snapshot="2026-12-24T00:00:00.123456000Z",prefix="projects/"+project+"/databases/(default)/documents";
const stamp={seconds:"1798070400",nanos:123456000};
const old={seconds:"1797984000",nanos:123456789};
const doc={name:prefix+"/players/p",createTime:old,updateTime:old,fields:{large:{integerValue:"9007199254740993"},special:{doubleValue:Infinity},nested:{mapValue:{fields:{zero:{integerValue:"0"},none:{nullValue:"NULL_VALUE"},list:{arrayValue:{values:[{timestampValue:old},{bytesValue:"YQ=="},{booleanValue:false}]}}}}}}};
function env(){
 const vals={NODE_ENV:"test",LUDI_M04E2B2_ISOLATED:"1",GCLOUD_PROJECT:project,GOOGLE_CLOUD_PROJECT:project,FIREBASE_ADMIN_PROJECT_ID:project,FIRESTORE_EMULATOR_HOST:"127.0.0.1:18780",VERCEL:undefined,CLOUD_RUN_JOB:undefined,K_SERVICE:undefined,GOOGLE_APPLICATION_CREDENTIALS:undefined,FIREBASE_AUTH_EMULATOR_HOST:undefined};
 const before=Object.fromEntries(Object.keys(vals).map(k=>[k,process.env[k]]));
 const set=o=>{for(const [k,v] of Object.entries(o)){if(v===undefined)delete process.env[k];else process.env[k]=v;}};
 set(vals);return ()=>set(before);
}
test("gRPC seconds/nanos esatti, niente arrotondamento o data invalida",()=>{
 assert.deepEqual(time(snapshot),stamp);
 for(const invalid of ["2026-12-24T00:00:00.123456789Z","2026-02-30T00:00:00.123456000Z","2026-12-24T00:00:00Z"])assert.throws(()=>time(invalid),/E2B_TIME/);
});
test("conversione protobuf tipizzata, int64, nanos, bytes e null senza perdita",()=>{
 const d=decode(convert(doc),scope);
 assert.equal(d.data.large.value,"9007199254740993");
 assert.equal(d.data.special.value,"Infinity");
 assert.equal(d.data.nested.zero,0);assert.equal(d.data.nested.none,null);
 assert.equal(d.data.nested.list[0].value,"2026-12-23T00:00:00.123456789Z");
 assert.equal(d.data.nested.list[1].value,"YQ==");assert.equal(d.data.nested.list[2],false);
});
test("antenati mancanti, tipi inattesi e metadati incompleti",()=>{
 assert.deepEqual(convert({name:prefix+"/missing/p",fields:{}}),{name:prefix+"/missing/p"});
 for(const bad of [{name:doc.name,fields:{a:{stringValue:"x"}}},{...doc,updateTime:undefined},{...doc,fields:{x:{integerValue:9007199254740992}}},{...doc,fields:{x:{otherValue:1}}},{...doc,fields:{x:{doubleValue:-0}}}])assert.throws(()=>convert(bad),/E2B_GRPC/);
});
test("listing RPC paginato: stesso timestamp su radice, documenti e sottocollezioni",async()=>{
 const restore=env(),calls=[];
 try{
 const t=create(async(method,request)=>{
  calls.push({method,request});assert.deepEqual(request.readTime,stamp);
  if(method==="ListCollectionIds")return request.parent===prefix?{collectionIds:["players","missing"]}:{...(request.parent===prefix+"/missing/ghost"?{collectionIds:["children"]}:{})};
  assert.equal(request.showMissing,true);
  if(request.collectionId==="players")return request.pageToken?{}:{documents:[doc],nextPageToken:"p2"};
  if(request.collectionId==="missing")return {documents:[{name:prefix+"/missing/ghost"}]};
  return {documents:[{...doc,name:prefix+"/missing/ghost/children/sub"}]};
 },1);
 const r=await read(scope,snapshot,t);assert.equal(r.status,"INVENTORY_LOCAL_COMPLETE",r.reason);
 assert.deepEqual(r.missingAncestors,["missing/ghost"]);assert.equal(r.documents.length,2);
 assert.ok(calls.some(c=>c.request.pageToken==="p2"));assert.equal(r.productionWriteAuthorized,false);
 }finally{restore();}
});
test("gRPC fallito non ripiega su REST o letture non pinning; isolamento a ogni chiamata",async()=>{
 const restore=env();let count=0;
 try{
 const t=create(async()=>{count++;throw Error("E2B_GRPC_INVALID_ARGUMENT");});
 const r=await read(scope,snapshot,t);assert.equal(r.status,"REVIEW");assert.equal(r.reason,"E2B_GRPC_INVALID_ARGUMENT");assert.deepEqual(r.documents,[]);assert.equal(count,1);
 process.env.FIRESTORE_EMULATOR_HOST="firestore.googleapis.com:443";
 const blocked=await read(scope,snapshot,t);assert.equal(blocked.reason,"E2B_EMULATOR_ONLY");assert.equal(count,1);
 }finally{restore();}
});
