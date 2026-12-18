import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { initializeApp, deleteApp, type App } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { acquirePlayerMergeLock, releasePlayerMergeLock } from "../src/services/player/playerMergeLock";
import { assertPlayerMergeUnlocked, assertExistingRosterPlayers } from "../src/services/player/playerMergeWriteGuard";
import { assertMatchReportReferencesAvailable } from "../src/services/match/MatchReportPlayerMergeGuard";
import { assertMatchweekAwardReferencesAvailable } from "../src/services/matchweek/MatchweekAwardsPlayerMergeGuard";
import { assertChampionsReferencesAvailable } from "../src/services/awards/HallOfChampionsPlayerMergeGuard";
import { acquireHistoricalArchiveLock, releaseHistoricalArchiveLock } from "../src/services/season/historicalArchiveLock";
import { withGameOperationWrite, assertVotingReferencesCurrent } from "../src/server/games/PlayerMergeGameWriteGuard";
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertFails, assertSucceeds, type RulesTestEnvironment } from "@firebase/rules-unit-testing";

const projectId="demo-ludi-player-merge-v3";
const id="cleanup-e15-fixture-player";
let db:Firestore, app:App, rules:RulesTestEnvironment;
beforeAll(async()=>{
  if(process.env.LUDI_E15_ISOLATED!=="1"||process.env.GCLOUD_PROJECT!==projectId||
    process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:8188"||process.env.FIREBASE_AUTH_EMULATOR_HOST!=="127.0.0.1:9198"||
    process.env.NODE_ENV!=="test"||process.env.LUDI_PLAYER_MERGE_ENABLED!=="true"||process.env.LUDI_PLAYER_MERGE_V3_DEMO!=="true")throw Error("E15_DEMO_ONLY");
  app=initializeApp({projectId},"cleanup-e15-control");
  db=getFirestore(app);
  rules=await initializeTestEnvironment({projectId,firestore:{host:"127.0.0.1",port:8188,rules:readFileSync("firestore.rules","utf8")}});
  await rules.clearFirestore();
  await db.doc("admins/e15-admin").set({active:true});
  await db.doc("players/"+id).set({firstName:"Demo",lastName:"E15"});
});
afterAll(async()=>{if(rules)await rules.cleanup();if(db)await db.terminate();if(app)await deleteApp(app);});
const client=()=>rules.authenticatedContext("e15-admin").firestore();
const actions=["delete-demo","restore-delete-demo"] as const;
describe("E15 real shared mutex: cleanup and recovery",()=>{
  it.each(actions)("blocks real writer guards and client writes during %s",async action=>{
    const token=await acquirePlayerMergeLock(db,action);
    try{
      await expect(db.runTransaction(tx=>assertPlayerMergeUnlocked(db,tx))).rejects.toThrow("PLAYER_MERGE_BUSY");
      await expect(acquireHistoricalArchiveLock(db,"e15-admin","import")).rejects.toThrow("PLAYER_MERGE_BUSY");
      for(const kind of ["voting-admin","quiz-rollover","quiz-attempt","games-reset"] as const){
        let entered=false;
        await expect(withGameOperationWrite(db,kind,async()=>{entered=true;})).rejects.toThrow("PLAYER_MERGE_BUSY");
        expect(entered).toBe(false);
      }
      const c=client();
      await assertFails(c.doc("players/"+id).update({firstName:"Blocked"}));
      await assertFails(c.doc("historicalPlayerSeasonStats/e15-stat").set({playerId:id}));
      await assertFails(c.doc("hallOfFame/e15-award").set({playerId:id}));
      await assertFails(c.doc("disciplinaryRecords/e15-record").set({playerId:id}));
      await assertSucceeds(c.doc("players/"+id).get());
      await expect(releasePlayerMergeLock(db,"not-the-owner")).rejects.toThrow();
      expect((await db.doc("playerMergeLocks/global").get()).exists).toBe(true);
    }finally{await releasePlayerMergeLock(db,token);}
    await assertSucceeds(client().doc("players/"+id).update({firstName:"Allowed"}));
  });
  it("archive import and each games lease exclude both cleanup operations",async()=>{
    const token=await acquireHistoricalArchiveLock(db,"e15-admin","import");
    try{for(const action of actions)await expect(acquirePlayerMergeLock(db,action)).rejects.toThrow("Archivio storico");}
    finally{await releaseHistoricalArchiveLock(db,"e15-admin",token);}
    for(const kind of ["voting-admin","quiz-rollover","quiz-attempt","games-reset"] as const)
      await withGameOperationWrite(db,kind,async()=>{
        for(const action of actions)await expect(acquirePlayerMergeLock(db,action)).rejects.toThrow("Automatismi in corso");
      });
  });
  it("stale references stay blocked after mutex release; ordinary profiles remain available",async()=>{
    const marker=db.doc("playerMergeTombstones/"+id);
    await marker.set({kind:"cleanup-e7-demo-v1",playerId:id});
    try{
      await expect(db.runTransaction(tx=>assertExistingRosterPlayers(db,tx,[id]))).rejects.toThrow("PLAYER_MERGE_MISSING");
      await expect(db.runTransaction(tx=>assertMatchReportReferencesAvailable(db,tx,{homePresentPlayerIds:[id]}))).rejects.toThrow("STALE_REPORT_PLAYER");
      await expect(db.runTransaction(tx=>assertMatchweekAwardReferencesAvailable(db,tx,{confirmedTeamOfWeekPlayers:[{playerId:id}]}))).rejects.toThrow("STALE_AWARDS_PLAYER");
      await expect(db.runTransaction(tx=>assertChampionsReferencesAvailable(db,tx,{roster:[{playerId:id}]}))).rejects.toThrow("STALE_CHAMPIONS_PLAYER");
      await expect(db.runTransaction(tx=>assertVotingReferencesCurrent(db,tx,[id]))).rejects.toThrow("STALE_VOTING_PLAYER");
      const c=client();
      await assertFails(c.doc("players/"+id).update({firstName:"Blocked"}));
      await assertFails(c.doc("historicalPlayerSeasonStats/e15-stat").set({playerId:id}));
      await assertFails(c.doc("hallOfFame/e15-award").set({playerId:id}));
      await assertFails(c.doc("disciplinaryRecords/e15-record").set({playerId:id}));
    }finally{await marker.delete();}
    await expect(db.runTransaction(tx=>assertExistingRosterPlayers(db,tx,[id]))).resolves.toBeUndefined();
    await expect(db.runTransaction(tx=>assertMatchReportReferencesAvailable(db,tx,{homePresentPlayerIds:[id]}))).resolves.toBeUndefined();
    await assertSucceeds(client().doc("historicalPlayerSeasonStats/e15-stat").set({playerId:id}));
  });
  it("exactly one side wins simultaneous games lease / cleanup acquisition",async()=>{
    let resume!:()=>void,entered!:()=>void;
    const pause=new Promise<void>(r=>{resume=r;});
    const started=new Promise<void>(r=>{entered=r;});
    const worker=withGameOperationWrite(db,"quiz-rollover",async()=>{entered();await pause;});
    const workerState=Promise.race([started.then(()=>true),worker.then(()=>true,()=>false)]);
    const lock=acquirePlayerMergeLock(db,"delete-demo").then(token=>token,()=>null);
    const [active,token]=await Promise.all([workerState,lock]);
    try{expect(Number(active)+Number(Boolean(token))).toBe(1);}
    finally{resume();await Promise.allSettled([worker]);if(token)await releasePlayerMergeLock(db,token);}
    expect((await db.collection("playerMergeAutomationLocks").get()).empty).toBe(true);
    expect((await db.doc("playerMergeLocks/global").get()).exists).toBe(false);
  });
});
