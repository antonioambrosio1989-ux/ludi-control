import {test,expect,vi} from "vitest";
import {initializeApp,deleteApp,getApps} from "firebase-admin/app";
import {getFirestore,type Firestore} from "firebase-admin/firestore";
import {getAuth,type Auth} from "firebase-admin/auth";
import {NextRequest} from "next/server";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {resolve} from "node:path";
import {createServer} from "vite";
import {chromium,type Browser} from "@playwright/test";
import {DEMO_PROJECT,canApplyMergeInDemo} from "../src/services/player/playerMergeSafety";
import {FINAL_EPOCH_PATH} from "../src/server/player/PlayerCleanupMaintenance";
import {fixture,competition} from "./player-cleanup-e7-fixture";

const mocked=vi.hoisted(()=>({db:undefined as Firestore|undefined,auth:undefined as Auth|undefined}));
vi.mock("server-only",()=>({}));
vi.mock("@/src/lib/firebaseAdmin",()=>({get adminDb(){return mocked.db;},get adminAuth(){return mocked.auth;}}));

test("A7E real residual panel, asynchronous requests, independent worker, browser reload and restore",async()=>{
 if(!canApplyMergeInDemo(process.env,DEMO_PROJECT)||process.env.GCLOUD_PROJECT!==DEMO_PROJECT||
    process.env.GOOGLE_CLOUD_PROJECT!==DEMO_PROJECT||process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:8188"||
    process.env.FIREBASE_AUTH_EMULATOR_HOST!=="127.0.0.1:9198"||process.env.LUDI_CLEANUP_FINAL_DEMO!=="1"||
    process.env.LUDI_CLEANUP_AUTONOMOUS_DEMO!=="1"||process.env.VERCEL||process.env.LUDI_CLEANUP_FINAL_MODE||getApps().length)
      throw Error("A4B DEMO ONLY");
 vi.stubEnv("FIREBASE_ADMIN_PROJECT_ID",DEMO_PROJECT);
 vi.stubEnv("LUDI_CLEANUP_AUTONOMOUS_API_DEMO","1");
 vi.stubEnv("LUDI_CLEANUP_ASYNC_API_DEMO","1");
 const worker=process.env.LUDI_A7D_WORKER_JS;if(!worker)throw Error("A7E COMPILED WORKER REQUIRED");
 const exec=promisify(execFile);
 const app=initializeApp({projectId:DEMO_PROJECT},"cleanup-a4b");
 const db=getFirestore(app,"default"),auth=getAuth(app);mocked.db=db;mocked.auth=auth;
 let browser:Browser|undefined,server:Awaited<ReturnType<typeof createServer>>|undefined;
 try{
  expect(await db.listCollections()).toHaveLength(0);
  const x=fixture("a4b"),ids=[x.a,x.b];
  const rows=[...x.rows,
   {path:"players/registered",data:{firstName:"Test",lastName:"Protetto",competitionId:competition,syntheticCleanupFixture:true}},
   {path:"seasonPlayers/a4b-active",data:{seasonId:x.sid,playerId:"registered",teamId:"home",status:"active",role:"Attaccante",syntheticCleanupFixture:true}}];
  const seed=db.batch();for(const r of rows)seed.create(db.doc(r.path),r.data);
  seed.create(db.doc("competitions/"+competition),{name:"Synthetic",syntheticCleanupFixture:true});
  seed.create(db.doc(FINAL_EPOCH_PATH),{kind:"cleanup-public-epoch-v1",epoch:1});await seed.commit();
  const uid="a4b-admin",email=uid+"@example.invalid",password="SyntheticDemo-123!";
  await auth.createUser({uid,email,password});
  await db.doc("admins/"+uid).create({active:true});
  const login=await fetch("http://127.0.0.1:9198/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-a4b",{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email,password,returnSecureToken:true})});
  expect(login.ok).toBe(true);
  const {idToken:token}=await login.json() as {idToken:string};expect(typeof token).toBe("string");
  const api=await import("../app/api/admin/player-cleanup-autonomous/route");
  const audit=await import("../app/api/admin/player-residual-audit/route");
  const preview=await import("../app/api/admin/player-cleanup-preview/route");
  const repo=process.cwd(),host="127.0.0.1",port=41778,base="http://"+host+":"+port,root=resolve(repo,"scripts/player-cleanup-a4b");
  server=await createServer({root,configFile:false,envFile:false,define:{__A4B_TOKEN__:JSON.stringify(token)},
   resolve:{alias:[{find:"@/src/lib/firebase",replacement:resolve(root,"auth.ts")},{find:"@",replacement:repo}]},
   server:{host,port,strictPort:true,hmr:false,fs:{allow:[repo]}},
   plugins:[{name:"a4b-real-route-bridge",configureServer(vite){
    vite.middlewares.use((req,res,next)=>{
     const url=new URL(req.url??"/",base);
     if(!url.pathname.startsWith("/api/"))return next();
     void (async()=>{
      const headers=new Headers();
      for(const [k,v] of Object.entries(req.headers))if(typeof v==="string")headers.set(k,v);
      const chunks:Buffer[]=[];let size=0;
      for await(const chunk of req){const b=Buffer.from(chunk);size+=b.length;if(size>8192)throw Error("A4B_BODY_LIMIT");chunks.push(b);}
      const request=new NextRequest(url,{method:req.method,headers,...(req.method==="POST"?{body:Buffer.concat(chunks).toString("utf8")}:{})});
      let response:Response;
      if(url.pathname==="/api/admin/player-residual-audit"&&req.method==="GET")response=await audit.GET(request);
      else if(url.pathname==="/api/admin/player-cleanup-preview"&&req.method==="GET")response=await preview.GET(request);
      else if(url.pathname==="/api/admin/player-cleanup-autonomous"&&req.method==="GET")response=await api.GET(request);
      else if(url.pathname==="/api/admin/player-cleanup-autonomous"&&req.method==="POST")response=await api.POST(request);
      else response=Response.json({error:"NOT_FOUND"},{status:404});
      res.statusCode=response.status;response.headers.forEach((v,k)=>res.setHeader(k,v));res.end(await response.text());
     })().catch(e=>{console.error("A4B bridge:",e instanceof Error?e.message:"unknown");if(!res.headersSent){res.statusCode=503;res.end();}});
    });
   }}]});
  await server.listen();
  try{browser=await chromium.launch({headless:true});}catch{browser=await chromium.launch({headless:true,channel:"msedge"});}
  const page=await browser.newPage();page.setDefaultTimeout(90000);
  const epoch=async()=> (await db.doc(FINAL_EPOCH_PATH).get()).get("epoch");
  const alive=async()=>{for(const id of ids)expect((await db.doc("players/"+id).get()).exists).toBe(true);};
  async function run(phase:"prepare"|"execute"){
   const pending=await db.collection("playerCleanupAutonomousRequests").where("status","==","pending").get();
   expect(pending.docs).toHaveLength(1);
   const id=pending.docs[0].get("jobId");
   expect(pending.docs[0].get("phase")).toBe(phase);
   const {stdout}=await exec(process.execPath,[worker!,id,phase],{timeout:100000,env:{...process.env}});
   expect(stdout).toContain('"kind":"CLEANUP_DISPATCH_WORKER_DEMO"');
  }
  await page.goto(base);
  await page.getByRole("button",{name:"Analizza residui",exact:true}).waitFor();
  expect(await page.getByRole("region",{name:"Registro operazioni autonome"}).count()).toBe(0);
  await page.goto(base+"?mode=async");
  await page.getByRole("button",{name:"Analizza residui",exact:true}).click();
  await page.getByRole("button",{name:"Protetti",exact:true}).click();
  expect(await page.getByRole("checkbox",{name:"Seleziona Test Protetto"}).isDisabled()).toBe(true);
  await page.getByRole("button",{name:"Candidati",exact:true}).click();
  for(const name of ["Mario Rossi","Luca Verdi"])await page.getByRole("checkbox",{name:"Seleziona "+name}).check();
  await page.getByRole("button",{name:"Simula eliminazione",exact:true}).click();
  await page.getByText("Piano della selezione compatibile",{exact:true}).waitFor();
  await page.getByRole("button",{name:"Prepara selezione (DEMO)",exact:true}).click();
  await page.getByRole("button",{name:"Genera piano di archiviazione (DEMO)",exact:true}).click();
  await page.getByText("Preparazione · In attesa del worker",{exact:true}).waitFor();
  await alive();expect(await epoch()).toBe(1);
  // Close the browsing context before the worker starts. No client continuation.
  await page.reload();
  await page.getByRole("button",{name:"Aggiorna registro"}).click();
  await page.getByRole("button",{name:"Apri preparazione",exact:true}).click();
  await page.getByRole("region",{name:"Dettaglio richiesta"}).getByText("Preparazione · In attesa del worker",{exact:true}).waitFor();
  expect(await page.getByRole("button",{name:"Conferma piano (DEMO)"}).count()).toBe(0);
  await run("prepare");
  await page.getByText("Archiviazione · Da confermare",{exact:true}).waitFor();
  await alive();expect(await epoch()).toBe(1);
  const confirm=page.getByRole("button",{name:"Conferma piano (DEMO)"});
  page.once("dialog",d=>d.dismiss());await confirm.click();await alive();
  page.once("dialog",d=>d.accept());await confirm.click();
  await page.getByText("Archiviazione · Confermato",{exact:true}).waitFor();
  const execute=page.getByRole("button",{name:"Esegui archiviazione (DEMO)"});
  page.once("dialog",d=>d.accept());await execute.click();
  await page.getByText("Esecuzione · In attesa del worker",{exact:true}).waitFor();
  await alive();expect(await epoch()).toBe(1);
  await page.reload();
  await page.getByRole("button",{name:"Aggiorna registro"}).click();
  await page.getByRole("button",{name:"Apri preparazione",exact:true}).click();
  await page.getByRole("region",{name:"Dettaglio richiesta"}).getByText("Esecuzione · In attesa del worker",{exact:true}).waitFor();
  expect(await page.getByRole("button",{name:"Esegui archiviazione (DEMO)"}).count()).toBe(0);
  await run("execute");
  await page.getByText("Archiviazione · Completato",{exact:true}).waitFor();
  for(const id of ids)expect((await db.doc("players/"+id).get()).exists).toBe(false);
  expect(await epoch()).toBe(2);
  expect((await db.doc("players/registered").get()).exists).toBe(true);
  expect(JSON.stringify((await db.doc(x.reportPath).get()).data())).not.toContain(x.a);
  await page.getByRole("button",{name:"Prepara ripristino gruppo (DEMO)"}).click();
  await page.getByRole("region",{name:"Dettaglio richiesta"}).getByText("Preparazione · In attesa del worker",{exact:true}).waitFor();
  await run("prepare");
  await page.getByText("Ripristino · Da confermare",{exact:true}).waitFor();
  page.once("dialog",d=>d.accept());await page.getByRole("button",{name:"Conferma piano (DEMO)"}).click();
  await page.getByText("Ripristino · Confermato",{exact:true}).waitFor();
  page.once("dialog",d=>d.accept());await page.getByRole("button",{name:"Esegui ripristino (DEMO)"}).click();
  await page.getByRole("region",{name:"Dettaglio richiesta"}).getByText("Esecuzione · In attesa del worker",{exact:true}).waitFor();
  expect(await epoch()).toBe(2);
  await run("execute");
  await page.getByText("Ripristino · Completato",{exact:true}).waitFor();
  expect(await epoch()).toBe(3);
  for(const row of rows)expect((await db.doc(row.path).get()).data()).toEqual(row.data);
  expect((await db.doc("playerMergeLocks/global").get()).exists).toBe(false);
 }finally{try{await browser?.close();}finally{try{await server?.close();}finally{await db.terminate();await deleteApp(app);vi.unstubAllEnvs();}}}
},420000);
