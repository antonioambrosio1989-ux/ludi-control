import { beforeAll, afterAll, expect, test, vi } from "vitest";
import { initializeApp, deleteApp, type App } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { NextRequest } from "next/server";
import { PLAYER_WRITE_MUTEX, PLAYER_WRITE_LEASES } from "../src/server/player/PlayerWriteCoordination";
import { savePredictionConfig, publishPredictionRound, savePredictionTicket, syncPerfectPredictionWinnerNotifications, getPredictionConfig } from "../src/server/games/prediction/GamesPredictionServer";
import { getSurvivorConfig, saveSurvivorConfig, saveSurvivorChoice, getSurvivorRuntime } from "../src/server/games/survivor/GamesSurvivorServer";
import { consumeApiRateLimit, enforceUserApiRateLimit } from "../src/lib/apiRateLimit";
import { POST as predictionPOST } from "../app/api/games/predictions/[gameId]/route";
import { GET as survivorGET, POST as survivorPOST } from "../app/api/games/survivor/[gameId]/route";

let db: Firestore;
let app: App;
vi.mock("server-only",()=>({}));
vi.mock("@/src/lib/firebaseAdmin",()=>({get adminDb(){return db;}}));
// Authenticated synthetic test actors, no network/real credentials.
vi.mock("@/src/lib/requireGamesApiAccess",()=>({requireGamesApiAccess:async()=>({ok:true,decodedToken:{uid:"a2b1-user"}})}));

beforeAll(async()=>{
  if(process.env.GCLOUD_PROJECT!=="demo-ludi-player-merge-v3" ||
     process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:8188" ||
     process.env.FIREBASE_AUTH_EMULATOR_HOST!=="127.0.0.1:9198" ||
     process.env.NODE_ENV!=="test") throw Error("A2B1 DEMO ONLY");
  app=initializeApp({projectId:"demo-ludi-player-merge-v3"},"cleanup-a2b1");
  db=getFirestore(app,"default");
  expect(await db.listCollections()).toHaveLength(0);
  await db.doc("competitions/a2b1").create({status:"active",name:"Demo"});
  await db.doc("seasons/a2b1").create({competitionId:"a2b1",status:"active"});
});
afterAll(async()=>{if(db)await db.terminate();if(app)await deleteApp(app);});
const input={gameId:"a2b1",competitionId:"a2b1",adminUid:"a2b1-admin"};
const rate={identity:"uid:a2b1",policy:{scope:"a2b1",limit:2,windowMs:60000}};

test("actual writers and HTTP entrypoints reject maintenance before any business write",async()=>{
  const ref=db.doc(PLAYER_WRITE_MUTEX);
  await ref.create({token:"a2b1",action:"archive"});
  try {
    for(const run of [
      ()=>savePredictionConfig(input),()=>publishPredictionRound({...input,matchweek:1}),
      ()=>savePredictionTicket(input.gameId,"a2b1-user",[]),()=>syncPerfectPredictionWinnerNotifications(),
      ()=>saveSurvivorConfig(input),()=>getSurvivorRuntime(input.gameId,"a2b1-user"),
      ()=>saveSurvivorChoice(input.gameId,"a2b1-user","team"),()=>consumeApiRateLimit(rate),
    ]) await expect(run()).rejects.toThrow("PLAYER_MERGE_BUSY");
    expect((await enforceUserApiRateLimit({userId:"a2b1-user",profile:"gamesQuizRead"}))?.status).toBe(503);
    const context={params:Promise.resolve({gameId:input.gameId})};
    const request=()=>new NextRequest("http://localhost/api/games/test/a2b1",{method:"POST",body:"{}"});
    for(const response of [await predictionPOST(request(),context),await survivorPOST(request(),context),await survivorGET(new NextRequest("http://localhost/api/games/survivor/a2b1"),context)]){
      expect(response.status).toBe(503);expect((await response.json()).code).toBe("PLAYER_MERGE_BUSY");
    }
    for(const name of ["gamesPredictionConfigs","gamesPredictionRounds","gamesPredictionSubmissions","gamesSurvivorConfigs","gamesSurvivorEntries","adminNotifications","apiRateLimits","gamesGamePurchases",PLAYER_WRITE_LEASES])
      expect((await db.collection(name).get()).empty).toBe(true);
    expect((await ref.get()).get("token")).toBe("a2b1");
  } finally {await ref.delete();}
});

test("normal config writes, rate limiting, notification sync and failure release work after unlock",async()=>{
  await savePredictionConfig(input);
  expect((await getPredictionConfig(input.gameId))?.competitionId).toBe("a2b1");
  await saveSurvivorConfig(input);
  expect((await getSurvivorConfig(input.gameId))?.seasonId).toBe("a2b1");
  expect(await syncPerfectPredictionWinnerNotifications()).toBe(0);
  expect((await consumeApiRateLimit(rate)).allowed).toBe(true);
  expect((await consumeApiRateLimit(rate)).allowed).toBe(true);
  expect((await consumeApiRateLimit(rate)).allowed).toBe(false);
  await expect(savePredictionConfig({...input,competitionId:"missing"})).rejects.toThrow("ACTIVE_COMPETITION_REQUIRED");
  expect((await db.collection(PLAYER_WRITE_LEASES).get()).empty).toBe(true);
  expect((await db.doc(PLAYER_WRITE_MUTEX).get()).exists).toBe(false);
});
