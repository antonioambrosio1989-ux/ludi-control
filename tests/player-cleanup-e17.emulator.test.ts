import {test,expect} from "vitest";
import {initializeApp,deleteApp} from "firebase-admin/app";
import {getFirestore} from "firebase-admin/firestore";
import {randomBytes} from "node:crypto";
import {writeFileSync} from "node:fs";
import {resolve} from "node:path";
import {createServer} from "vite";
import {chromium,type Browser} from "@playwright/test";
import {DEMO_PROJECT,canApplyMergeInDemo} from "../src/services/player/playerMergeSafety";
import {archivePlayerBatchInDemo,restorePlayerBatchInDemo} from "../src/server/player/PlayerCleanupBatchDemo";
import {readPlayerCleanupInventory} from "../src/server/player/PlayerCleanupAuditServer";
import {E2_COLLECTIONS,buildPlayerCleanupAudit} from "../src/services/player/PlayerCleanupReadModel";
import {readCleanupSelectionPreview} from "../src/server/player/PlayerCleanupPreviewServer";
import {parseCleanupPreviewSelection} from "../src/services/player/PlayerCleanupPreviewModel";
import {parseTemporaryLineupGuestId,isArchivedMatchPlayerId} from "../src/services/match/TemporaryMatchPlayer";
import {fixture,competition} from "./player-cleanup-e7-fixture";

test("E17: browser real panel, select A/B, confirm, archive, validate and restore",async()=>{
 if(process.env.LUDI_E17_ISOLATED!=="1"||process.env.GCLOUD_PROJECT!==DEMO_PROJECT||
  !canApplyMergeInDemo(process.env,DEMO_PROJECT)||process.env.LUDI_PLAYER_CLEANUP_E4_DEMO!=="true"||
  process.env.LUDI_PLAYER_CLEANUP_E7_DEMO!=="true"||!/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST??"")||
  !process.env.LUDI_E17_FIXTURE)throw Error("E17 DEMO ONLY");
 const app=initializeApp({projectId:DEMO_PROJECT},"cleanup-e17");
 const db=getFirestore(app,"default");
 let browser:Browser|undefined,server:Awaited<ReturnType<typeof createServer>>|undefined;
 try{
  expect(Reflect.get(db,"projectId")).toBe(DEMO_PROJECT);
  expect(await db.listCollections()).toHaveLength(0);
  const x=fixture("e17"),zero="cleanup-e4-fixture-e17-zero",ids=[x.a,x.b,zero].sort();
  const rows=[...x.rows,
   {path:"players/"+zero,data:{firstName:"Paolo",lastName:"Zero",competitionId:competition,syntheticCleanupFixture:true}},
   {path:"players/registered",data:{firstName:"Test",lastName:"Protetto",competitionId:competition,syntheticCleanupFixture:true}},
   {path:"seasonPlayers/e17-active",data:{seasonId:x.sid,playerId:"registered",teamId:"home",status:"active",role:"Attaccante",syntheticCleanupFixture:true}}];
  const seed=db.batch();for(const r of rows)seed.create(db.doc(r.path),r.data);await seed.commit();
  const token=randomBytes(32).toString("hex"),repo=process.cwd(),host="127.0.0.1",port=41777;
  const root=resolve(repo,"scripts/player-cleanup-e17");
  function selection(value:unknown){
   const s=parseCleanupPreviewSelection(competition,value);
   if(!s.playerIds.every(id=>ids.includes(id)))throw Error("E17_ID_NOT_ALLOWED");
   return s;
  }
  async function history(){
   const snap=await db.collection("playerCleanupE7DemoAudits").get();
   return {demoOnly:true as const,batches:snap.docs.map(d=>{
    const s=selection(d.get("playerIds"));const status:unknown=d.get("status");
    if(d.get("syntheticCleanupFixture")!==true||d.get("kind")!=="cleanup-e7-demo-v1"||
     d.get("competitionId")!==competition||d.id!==d.get("batchId")||!/^batch-[a-f0-9]{64}$/.test(d.id)||
     (status!=="completed"&&status!=="restored"))throw Error("E17_BAD_AUDIT");
    return {batchId:d.id,playerIds:s.playerIds,status};
   })};
  }
  let writing=false;
  server=await createServer({root,configFile:false,envFile:false,define:{__E17_TOKEN__:JSON.stringify(token)},
   resolve:{alias:[{find:"@/src/lib/firebase",replacement:resolve(root,"auth.ts")},{find:"@",replacement:repo}]},
   server:{host,port,strictPort:true,hmr:false,fs:{allow:[repo]}},
   plugins:[{name:"e17-emulator-only",configureServer(vite){
    vite.middlewares.use((req,res,next)=>{
     const url=new URL(req.url??"/","http://"+host);
     if(!url.pathname.startsWith("/api/"))return next();
     const send=(status:number,body:object)=>{res.statusCode=status;res.setHeader("Content-Type","application/json");res.setHeader("Cache-Control","no-store");res.end(JSON.stringify(body));};
     void (async()=>{
      if(req.headers.authorization!=="Bearer "+token)return send(403,{error:"E17_FORBIDDEN"});
      if(!canApplyMergeInDemo(process.env,DEMO_PROJECT)||process.env.LUDI_E17_ISOLATED!=="1")throw Error("E17_DEMO_ONLY");
      if(req.method==="GET"&&url.pathname==="/api/admin/player-residual-audit"&&url.searchParams.get("competitionId")===competition){
       const {inventory,documentsRead}=await readPlayerCleanupInventory(db,E2_COLLECTIONS);
       return send(200,{...buildPlayerCleanupAudit(inventory,competition),documentsRead,consistentSnapshot:false});
      }
      if(req.method==="GET"&&url.pathname==="/api/admin/player-cleanup-preview"&&url.searchParams.get("competitionId")===competition)
       return send(200,await readCleanupSelectionPreview(db,selection(url.searchParams.getAll("playerId"))));
      if(url.pathname!=="/api/admin/player-cleanup-e17-demo")return send(404,{error:"E17_NOT_FOUND"});
      if(req.method==="GET")return send(200,await history());
      if(req.method!=="POST"||req.headers["content-type"]!=="application/json"||writing)return send(409,{error:"E17_BLOCKED"});
      writing=true;
      try{
       let raw="";
       for await(const chunk of req){raw+=String(chunk);if(raw.length>4096)throw Error("E17_BODY_LIMIT");}
       const body=JSON.parse(raw);
       if(body.action==="archive"){
        const s=selection(body.playerIds);
        const plan=await readCleanupSelectionPreview(db,s);
        if(plan.batch.status!=="compatible")throw Error("E17_PREVIEW_BLOCKED");
        await archivePlayerBatchInDemo(db,competition,s.playerIds);
       }else if(body.action==="restore"){
        const record=(await history()).batches.find(b=>b.batchId===body.batchId&&b.status==="completed");
        if(!record)throw Error("E17_RESTORE_BLOCKED");
        await restorePlayerBatchInDemo(db,record.playerIds);
       }else throw Error("E17_BAD_ACTION");
       send(200,await history());
      }finally{writing=false;}
     })().catch(err=>{console.error("E17 request blocked:",err instanceof Error?err.message:"unknown");if(!res.headersSent)send(409,{error:"E17_REQUEST_BLOCKED"});});
    });
   }}]});
  await server.listen();
  const base="http://"+host+":"+port;
  const denied=await fetch(base+"/api/admin/player-cleanup-e17-demo",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"archive",playerIds:ids})});
  expect(denied.status).toBe(403);
  const protectedRequest=await fetch(base+"/api/admin/player-cleanup-e17-demo",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:JSON.stringify({action:"archive",playerIds:[x.a,"registered"]})});
  expect(protectedRequest.status).toBe(409);
  expect((await db.doc("players/"+x.a).get()).exists).toBe(true);
  const options={headless:process.env.LUDI_E17_VISIBLE!=="1",slowMo:process.env.LUDI_E17_VISIBLE==="1"?350:0};
  try{browser=await chromium.launch(options);}catch{browser=await chromium.launch({...options,channel:"msedge"});}
  const page=await browser.newPage();page.setDefaultTimeout(90000);
  await page.goto(base);
  await page.getByRole("button",{name:"Analizza residui",exact:true}).click();
  await page.getByRole("button",{name:/Rossi Mario/}).click();
  await page.getByText("Partite disputate (1)",{exact:true}).waitFor();
  await page.getByRole("button",{name:"Protetti",exact:true}).click();
  expect(await page.getByRole("checkbox",{name:"Seleziona Test Protetto"}).isDisabled()).toBe(true);
  await page.getByRole("button",{name:"Candidati",exact:true}).click();
  for(const name of ["Mario Rossi","Luca Verdi","Paolo Zero"])await page.getByRole("checkbox",{name:"Seleziona "+name}).check();
  await page.getByRole("button",{name:"Simula eliminazione",exact:true}).click();
  await page.getByText("Piano della selezione compatibile",{exact:true}).waitFor();
  expect(await page.getByText(/Gruppo A/).count()).toBe(1);
  expect(await page.getByText(/Gruppo B/).count()).toBe(2);
  const archive=page.getByRole("button",{name:"Archivia selezionati (DEMO)"});
  page.once("dialog",d=>d.dismiss());await archive.click();
  for(const id of ids)expect((await db.doc("players/"+id).get()).exists).toBe(true);
  page.once("dialog",d=>d.accept());await archive.click();
  await page.getByText(/Archiviazione DEMO completata/).waitFor();
  for(const id of ids)expect((await db.doc("players/"+id).get()).exists).toBe(false);
  const before=rows.find(r=>r.path===x.reportPath)!.data;
  const after=(await db.doc(x.reportPath).get()).data()!;
  const [ta,tb]=after.data.homePresentPlayerIds;
  expect(isArchivedMatchPlayerId(ta)).toBe(true);expect(isArchivedMatchPlayerId(tb)).toBe(true);
  expect(parseTemporaryLineupGuestId(ta)?.name).toBe("Mario Rossi");expect(parseTemporaryLineupGuestId(tb)?.name).toBe("Luca Verdi");
  expect(JSON.parse(JSON.stringify(after).replaceAll(ta,x.a).replaceAll(tb,x.b))).toEqual(before);
  expect((await db.doc(x.reportPath+"/versions/1").get()).get("data")).toEqual(after.data);
  expect((await db.doc(x.matchPath).get()).data()).toEqual(rows.find(r=>r.path===x.matchPath)!.data);
  expect((await db.doc("players/registered").get()).exists).toBe(true);
  await page.getByRole("button",{name:"Analizza residui",exact:true}).click();
  await page.getByText("Nessun giocatore corrisponde al filtro selezionato.").waitFor();
  expect(await page.getByRole("checkbox",{name:"Seleziona Mario Rossi"}).count()).toBe(0);
  const report=await history();expect(report.batches).toHaveLength(1);
  const restore=page.getByRole("button",{name:"Ripristina gruppo (DEMO)"});
  page.once("dialog",d=>d.accept());await restore.click();
  await page.getByText(/Ripristino DEMO completato/).waitFor();
  for(const r of rows)expect((await db.doc(r.path).get()).data()).toEqual(r.data);
  for(const id of ids)expect((await db.doc("playerMergeTombstones/"+id).get()).exists).toBe(false);
  expect((await db.doc("playerMergeLocks/global").get()).exists).toBe(false);
  await page.getByRole("button",{name:"Analizza residui",exact:true}).click();
  await page.getByRole("checkbox",{name:"Seleziona Mario Rossi"}).waitFor();
  writeFileSync(process.env.LUDI_E17_FIXTURE!,JSON.stringify({kind:"e17-synthetic-v1",ids,temporaryIds:[ta,tb],before,after,
    match:{id:x.mid,...rows.find(r=>r.path===x.matchPath)!.data,matchweek:1,date:"2026-10-01",published:true}}),"utf8");
 }finally{try{await browser?.close();}finally{try{await server?.close();}finally{await db.terminate();await deleteApp(app);}}}
},300000);
