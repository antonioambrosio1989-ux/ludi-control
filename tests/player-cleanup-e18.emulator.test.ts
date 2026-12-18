import {beforeAll,afterAll,test,expect,vi} from "vitest";
import {initializeApp,deleteApp,type App} from "firebase-admin/app";
import {getFirestore,type Firestore,type Transaction} from "firebase-admin/firestore";
import {getAuth,type Auth} from "firebase-admin/auth";
import type {NextRequest} from "next/server";
import {writeFileSync} from "node:fs";
import {DEMO_PROJECT,canApplyMergeInDemo} from "../src/services/player/playerMergeSafety";
import {archivePlayerBatchInDemo,restorePlayerBatchInDemo,CLEANUP_DEMO_EPOCH_PATH} from "../src/server/player/PlayerCleanupBatchDemo";
import {acquirePlayerMergeLock,releasePlayerMergeLock} from "../src/services/player/playerMergeLock";
import {assertPlayerMergeUnlocked,assertExistingRosterPlayers} from "../src/services/player/playerMergeWriteGuard";
import {assertMatchReportReferencesAvailable} from "../src/services/match/MatchReportPlayerMergeGuard";
import {withGameOperationWrite,assertVotingReferencesCurrent} from "../src/server/games/PlayerMergeGameWriteGuard";
import {readCleanupSelectionPreview} from "../src/server/player/PlayerCleanupPreviewServer";
import {parseCleanupPreviewSelection} from "../src/services/player/PlayerCleanupPreviewModel";
import {fixture,competition} from "./player-cleanup-e7-fixture";

const mocked=vi.hoisted(()=>({db:undefined as Firestore|undefined,auth:undefined as Auth|undefined}));
vi.mock("server-only",()=>({}));
vi.mock("@/src/lib/firebaseAdmin",()=>({get adminDb(){return mocked.db;},get adminAuth(){return mocked.auth;}}));

let app:App,db:Firestore,auth:Auth;
const audits=()=>db.collection("playerCleanupE7DemoAudits");
const epoch=async()=>Number((await db.doc(CLEANUP_DEMO_EPOCH_PATH).get()).get("epoch")??0);
const mutex=()=>db.doc("playerMergeLocks/global").get();
beforeAll(async()=>{
 if(process.env.LUDI_E18_ISOLATED!=="1"||process.env.GCLOUD_PROJECT!==DEMO_PROJECT||
 !canApplyMergeInDemo(process.env,DEMO_PROJECT)||process.env.LUDI_PLAYER_CLEANUP_E4_DEMO!=="true"||
 process.env.LUDI_PLAYER_CLEANUP_E7_DEMO!=="true"||process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:8188"||
 process.env.FIREBASE_AUTH_EMULATOR_HOST!=="127.0.0.1:9198"||!process.env.LUDI_E18_FIXTURE)throw Error("E18 DEMO ONLY");
 app=initializeApp({projectId:DEMO_PROJECT},"cleanup-e18-control");
 db=getFirestore(app,"default");auth=getAuth(app);mocked.db=db;mocked.auth=auth;
 expect(Reflect.get(db,"projectId")).toBe(DEMO_PROJECT);
 expect(await db.listCollections()).toHaveLength(0);
},120000);
afterAll(async()=>{if(db)await db.terminate();if(app)await deleteApp(app);});
async function seed(tag:string){
 const x=fixture(tag),batch=db.batch();
 // Public loader reads only published matches.
 const match=x.rows.find(r=>r.path===x.matchPath)!;
 Object.assign(match.data,{published:true,matchweek:1,date:"2026-10-01",time:"21:30",matchType:"regularSeason"});
 for(const r of x.rows)batch.create(db.doc(r.path),r.data);
 await batch.commit();return x;
}
async function intact(x:ReturnType<typeof fixture>){
 for(const r of x.rows)expect((await db.doc(r.path).get()).data()).toEqual(r.data);
 expect((await mutex()).exists).toBe(false);
}
async function absent(x:ReturnType<typeof fixture>){
 for(const id of [x.a,x.b])expect((await db.doc("players/"+id).get()).exists).toBe(false);
 expect((await mutex()).exists).toBe(false);
}
// Inject an application interruption immediately before or after the second
// transaction (the actual archive/restore commit). The first is lock acquisition.
// No SDK method is replaced outside this test or synthetic project.
async function interrupt(mode:"before"|"after",work:()=>Promise<unknown>){
 const original=db.runTransaction.bind(db);let calls=0;
 const spy=vi.spyOn(db,"runTransaction");
 type Opt=Parameters<Firestore["runTransaction"]>[1];
 const impl=async(fn:(tx:Transaction)=>Promise<unknown>,opts?:Opt)=>{
   const call=++calls;
   const result=await original(async tx=>{
     const value=await fn(tx);
     if(call===2&&mode==="before")throw Error("E18_INJECTED_BEFORE_COMMIT");
     return value;
   },opts);
   if(call===2&&mode==="after")throw Error("E18_INJECTED_AFTER_COMMIT");
   return result;
 };
 spy.mockImplementation(impl as Firestore["runTransaction"]);
 try{await expect(work()).rejects.toThrow("E18_INJECTED_"+mode.toUpperCase()+"_COMMIT");}
 finally{spy.mockRestore();}
 expect(calls).toBe(3);
}
test("double archive and double restore are mutually exclusive; generation moves only once per commit",async()=>{
 const x=await seed("e18-double"),before=await epoch(),count=(await audits().get()).size;
 const both=await Promise.allSettled([archivePlayerBatchInDemo(db,competition,[x.a,x.b]),archivePlayerBatchInDemo(db,competition,[x.b,x.a])]);
 expect(both.filter(r=>r.status==="fulfilled")).toHaveLength(1);
 expect((await audits().get()).size).toBe(count+1);expect(await epoch()).toBe(before+1);await absent(x);
 const restored=await Promise.allSettled([restorePlayerBatchInDemo(db,[x.a,x.b]),restorePlayerBatchInDemo(db,[x.b,x.a])]);
 expect(restored.filter(r=>r.status==="fulfilled")).toHaveLength(1);
 expect(await epoch()).toBe(before+2);await intact(x);
 await expect(archivePlayerBatchInDemo(db,competition,[x.a,x.b])).rejects.toThrow();
 expect(await epoch()).toBe(before+2);
});
test("interrupted archive before commit leaves no tombs, backup, report changes or generation; interrupted restore is atomic",async()=>{
 const x=await seed("e18-abort"),before=await epoch(),count=(await audits().get()).size;
 await interrupt("before",()=>archivePlayerBatchInDemo(db,competition,[x.a,x.b]));
 await intact(x);expect(await epoch()).toBe(before);expect((await audits().get()).size).toBe(count);
 for(const id of [x.a,x.b])expect((await db.doc("playerMergeTombstones/"+id).get()).exists).toBe(false);
 const result=await archivePlayerBatchInDemo(db,competition,[x.a,x.b]);
 const archived=(await db.doc(x.reportPath).get()).data(),backup=await db.doc(result.auditPath).collection("backups").get();
 await interrupt("before",()=>restorePlayerBatchInDemo(db,[x.a,x.b]));
 await absent(x); expect(await epoch()).toBe(before+1);
 expect((await db.doc(x.reportPath).get()).data()).toEqual(archived);
 expect((await db.doc(result.auditPath).get()).get("status")).toBe("completed");
 for(const doc of backup.docs)expect((await doc.ref.get()).data()).toEqual(doc.data());
 await restorePlayerBatchInDemo(db,[x.a,x.b]);await intact(x);expect(await epoch()).toBe(before+2);
});
test("lost acknowledgement after archive commit: durable audit allows inspection, no duplicate writes, exact recovery",async()=>{
 const x=await seed("e18-ack"),before=await epoch();
 await interrupt("after",()=>archivePlayerBatchInDemo(db,competition,[x.a,x.b]));
 await absent(x);expect(await epoch()).toBe(before+1);
 const records=await audits().where("playerIds","==",[x.a,x.b]).get();expect(records.size).toBe(1);
 expect(records.docs[0].get("status")).toBe("completed");
 await expect(archivePlayerBatchInDemo(db,competition,[x.b,x.a])).rejects.toThrow();
 expect(await epoch()).toBe(before+1);
 await interrupt("after",()=>restorePlayerBatchInDemo(db,[x.a,x.b]));
 expect((await records.docs[0].ref.get()).get("status")).toBe("restored");
 await intact(x);expect(await epoch()).toBe(before+2);
 await expect(restorePlayerBatchInDemo(db,[x.a,x.b])).rejects.toThrow();expect(await epoch()).toBe(before+2);
});
test("fresh guards reject obsolete preview, active writers, stale references and corrupt revision",async()=>{
 const x=await seed("e18-guard"),before=await epoch(),selection=parseCleanupPreviewSelection(competition,[x.a,x.b]);
 expect((await readCleanupSelectionPreview(db,selection)).batch.status).toBe("compatible");
 const award=db.doc("hallOfFame/e18-late-award");await award.create({winnerType:"player",playerId:x.a,syntheticCleanupFixture:true});
 await expect(archivePlayerBatchInDemo(db,competition,[x.a,x.b])).rejects.toThrow();
 await intact(x);expect(await epoch()).toBe(before);await award.delete();
 await withGameOperationWrite(db,"quiz-rollover",async()=>{
   await expect(archivePlayerBatchInDemo(db,competition,[x.a,x.b])).rejects.toThrow("Automatismi in corso");
 });
 const token=await acquirePlayerMergeLock(db,"delete-demo");
 try{
   await expect(db.runTransaction(tx=>assertPlayerMergeUnlocked(db,tx))).rejects.toThrow("PLAYER_MERGE_BUSY");
   await expect(archivePlayerBatchInDemo(db,competition,[x.a,x.b])).rejects.toThrow();
 }finally{await releasePlayerMergeLock(db,token);}
 const marker=db.doc(CLEANUP_DEMO_EPOCH_PATH),prior=(await marker.get()).data();
 await marker.set({epoch:"invalid",syntheticCleanupFixture:true});
 await expect(archivePlayerBatchInDemo(db,competition,[x.a,x.b])).rejects.toThrow("E18_INVALID_EPOCH");
 await intact(x);if(prior)await marker.set(prior);else await marker.delete();
 await archivePlayerBatchInDemo(db,competition,[x.a,x.b]);await absent(x);
 await expect(db.runTransaction(tx=>assertExistingRosterPlayers(db,tx,[x.a]))).rejects.toThrow("PLAYER_MERGE_MISSING");
 await expect(db.runTransaction(tx=>assertMatchReportReferencesAvailable(db,tx,{homePresentPlayerIds:[x.a]}))).rejects.toThrow("STALE_REPORT_PLAYER");
 await expect(db.runTransaction(tx=>assertVotingReferencesCurrent(db,tx,[x.a]))).rejects.toThrow("STALE_VOTING_PLAYER");
 await restorePlayerBatchInDemo(db,[x.a,x.b]);await intact(x);expect(await epoch()).toBe(before+2);
});
test("real Firebase Auth emulator and actual GET routes enforce active admin, no mutation verb",async()=>{
 const preview=await import("../app/api/admin/player-cleanup-preview/route");
 const audit=await import("../app/api/admin/player-residual-audit/route");
 await db.doc("competitions/"+competition).set({name:"Synthetic demo",syntheticCleanupFixture:true});
 async function token(uid:string,active:boolean|null){
   const email=uid+"@example.invalid",password="SyntheticDemo-123!";
   await auth.createUser({uid,email,password});
   if(active!==null)await db.doc("admins/"+uid).set({active,syntheticCleanupFixture:true});
   const r=await fetch("http://127.0.0.1:9198/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-e18",{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email,password,returnSecureToken:true})});
   expect(r.ok).toBe(true);const body=await r.json();expect(typeof body.idToken).toBe("string");return body.idToken as string;
 }
 const [valid,inactive,ordinary]=await Promise.all([token("e18-active",true),token("e18-inactive",false),token("e18-ordinary",null)]);
 const x=await seed("e18-auth");
 for(const route of [preview,audit]){
   for(const method of ["POST","PUT","PATCH","DELETE"])expect((route as unknown as Record<string,unknown>)[method]).toBeUndefined();
   const request=(idToken?:string)=>({headers:new Headers(idToken?{Authorization:"Bearer "+idToken}:{}),nextUrl:new URL("http://localhost/api/admin?competitionId="+competition+"&playerId="+x.a)} as unknown as NextRequest);
   expect((await route.GET(request())).status).toBe(401);
   expect((await route.GET(request("invalid"))).status).toBe(401);
   expect((await route.GET(request(inactive))).status).toBe(403);
   expect((await route.GET(request(ordinary))).status).toBe(403);
   const response=await route.GET(request(valid));expect(response.status).toBe(200);
   expect(response.headers.get("Cache-Control")).toBe("private, no-store");
   expect((await response.json()).deletionAuthorized).toBe(false);
 }
 await intact(x);
});
test("export real archive/restore snapshots for public cache prototype; disabled flags remain fail-closed",async()=>{
 const x=await seed("e18-public"),before=await epoch();
 const row=async()=>Promise.all(x.rows.map(async r=>({path:r.path,data:(await db.doc(r.path).get()).data()??null})));
 const initial=await row(),initialEpoch=(await db.doc(CLEANUP_DEMO_EPOCH_PATH).get()).data();
 const previous=process.env.LUDI_PLAYER_CLEANUP_E7_DEMO;delete process.env.LUDI_PLAYER_CLEANUP_E7_DEMO;
 try{await expect(archivePlayerBatchInDemo(db,competition,[x.a,x.b])).rejects.toThrow("E7_DEMO_ONLY");}
 finally{process.env.LUDI_PLAYER_CLEANUP_E7_DEMO=previous;}
 expect(await epoch()).toBe(before);
 await archivePlayerBatchInDemo(db,competition,[x.a,x.b]);
 const archived=await row(),archiveEpoch=(await db.doc(CLEANUP_DEMO_EPOCH_PATH).get()).data();
 await restorePlayerBatchInDemo(db,[x.a,x.b]);await intact(x);
 const restored=await row(),restoreEpoch=(await db.doc(CLEANUP_DEMO_EPOCH_PATH).get()).data();
 expect(archiveEpoch?.epoch).toBe(before+1);expect(restoreEpoch?.epoch).toBe(before+2);
 writeFileSync(process.env.LUDI_E18_FIXTURE!,JSON.stringify({kind:"e18-synthetic-v1",seasonId:x.sid,playerIds:[x.a,x.b],reportPath:x.reportPath,
  initial,archived,restored,initialEpoch:initialEpoch??null,archiveEpoch,restoreEpoch}),"utf8");
});
