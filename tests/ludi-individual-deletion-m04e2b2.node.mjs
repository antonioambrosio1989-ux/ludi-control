import test from "node:test";
import assert from "node:assert/strict";
import {registerHooks} from "node:module";
import {createServer} from "node:http";
registerHooks({resolve(s,c,n){if((c.parentURL?.endsWith("IndividualDeletionInventoryReader.ts")||c.parentURL?.endsWith("IndividualDeletionFirestoreCodec.ts"))&&s.startsWith(".")&&!s.endsWith(".ts"))return n(s+".ts",c);return n(s,c);}});
const {createIndividualEmulatorRestReader:create,M04E2B2_PROJECT:project}=await import("../src/services/player/IndividualDeletionEmulatorRestReader.ts");
const {readIndividualFirestoreInventory:read}=await import("../src/services/player/IndividualDeletionInventoryReader.ts");
const scope={projectId:project,databaseId:"(default)"},time="2026-12-24T00:00:00.123456000Z",prefix="/v1/projects/"+project+"/databases/(default)/documents";
const req={scope,readTime:time,parent:"",signal:new AbortController().signal};
const variables={NODE_ENV:"test",LUDI_M04E2B2_ISOLATED:"1",GCLOUD_PROJECT:project,GOOGLE_CLOUD_PROJECT:project,FIREBASE_ADMIN_PROJECT_ID:project,VERCEL:undefined,CLOUD_RUN_JOB:undefined,K_SERVICE:undefined,GOOGLE_APPLICATION_CREDENTIALS:undefined,FIREBASE_AUTH_EMULATOR_HOST:undefined};
async function fake(handler,run){
 const history=[],server=createServer(async (r,s)=>{
  let body="";for await(const c of r)body+=c;
  const entry={method:r.method,url:r.url,body:body?JSON.parse(body):undefined,auth:r.headers.authorization};history.push(entry);
  try{const response=handler(entry);s.writeHead(response.status??200,{"Content-Type":"application/json",...response.headers});s.end(JSON.stringify(response.data));}
  catch{s.writeHead(500);s.end();}
 });
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
 const env={...variables,FIRESTORE_EMULATOR_HOST:"127.0.0.1:"+server.address().port};
 const old=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
 const apply=e=>{for(const [k,v] of Object.entries(e))if(v===undefined)delete process.env[k];else process.env[k]=v;};
 try{apply(env);await run(history,env);}
 finally{apply(old);server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
}
test("REST: runQuery server time, listCollectionIds POST, listDocuments GET, readTime e paginazione",async()=>{
 await fake(r=>r.url.endsWith(":runQuery")?{data:[{readTime:"2026-12-24T00:00:00.123456Z"}]}:r.url.endsWith(":listCollectionIds")?{data:{collectionIds:["players"],nextPageToken:"a+b/="}}:{data:{documents:[]}},async history=>{
  const c=create(1);assert.equal(await c.acquireSnapshot(),time);
  const a=await c.transport.listCollectionIds({...req,parent:"players/p# x",pageToken:"a+b/="});assert.equal(a.readTime,time);
  await c.transport.listDocuments({...req,collectionId:"players",showMissing:true,pageToken:"a+b/="});
  assert.equal(history[0].url,prefix+":runQuery");assert.equal(history[0].method,"POST");
  assert.equal(history[1].url,prefix+"/players/p%23%20x:listCollectionIds");assert.deepEqual(history[1].body,{pageSize:1,readTime:time,pageToken:"a+b/="});
  const u=new URL(history[2].url,"http://localhost");assert.equal(history[2].method,"GET");assert.equal(u.pathname,prefix+"/players");assert.equal(u.searchParams.get("readTime"),time);assert.equal(u.searchParams.get("showMissing"),"true");assert.equal(u.searchParams.get("pageToken"),"a+b/=");
  assert.ok(history.every(r=>r.auth==="Bearer owner"));
 });
});
test("risposte vuote protobuf normalizzate; inventario integrato",async()=>{await fake(()=>({data:{}}),async()=>{const c=create(),r=await read(c.scope,time,c.transport);assert.equal(r.status,"INVENTORY_LOCAL_COMPLETE");assert.deepEqual(r.documents,[]);});});
test("rifiuta ambiente produzione, host remoto, credenziali, progetto e percorsi non validi",async()=>{
 await fake(()=>({data:{}}),async(history,env)=>{
  for(const [k,v] of [["VERCEL","1"],["GCLOUD_PROJECT","ludi-os"],["FIRESTORE_EMULATOR_HOST","firestore.googleapis.com:443"],["GOOGLE_APPLICATION_CREDENTIALS","secret"]]){
   process.env[k]=v;assert.throws(()=>create(),/E2B_EMULATOR_ONLY/);if(env[k]===undefined)delete process.env[k];else process.env[k]=env[k];
  }
  const c=create();await assert.rejects(c.transport.listCollectionIds({...req,scope:{...scope,projectId:"ludi-os"}}),/E2B_DOCUMENT_SCOPE/);
  await assert.rejects(c.transport.listCollectionIds({...req,parent:"a/../b/c"}),/E2B_DOCUMENT_SCOPE/);
  await assert.rejects(c.transport.listCollectionIds({...req,readTime:"2026-12-24T00:00:00.123456789Z"}),/E2B_TIME/);
  process.env.VERCEL="1";await assert.rejects(c.transport.listCollectionIds(req),/E2B_EMULATOR_ONLY/);assert.equal(history.length,0);
 });
});
test("redirect vietato, HTTP non OK e risposte sconosciute non diventano pagine vuote",async()=>{
 for(const [response,reason] of [[{status:302,headers:{Location:"/redirect"},data:{}},"E2B_READ_FAILED"],[{status:403,data:{error:"secret"}},"E2B_HTTP"],[{data:{error:"secret"}},"E2B_PAGE_SCHEMA"]]){
  await fake(()=>response,async history=>{const c=create(),r=await read(scope,time,c.transport);assert.equal(r.status,"REVIEW");assert.equal(r.reason,reason);assert.deepEqual(r.documents,[]);assert.equal(history.length,1);});
 }
});
test("runQuery senza snapshot o con documenti non certifica un readTime",async()=>{for(const data of [[],[{done:true}],[{readTime:time,document:{}}],[{readTime:time},{readTime:"2026-12-24T00:01:00Z"}]])await fake(()=>({data}),async()=>{await assert.rejects(create().acquireSnapshot(),/E2B_SNAPSHOT/);});});
