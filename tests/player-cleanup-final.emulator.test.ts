import {beforeAll,afterAll,test,expect} from "vitest";
import {initializeApp,deleteApp,type App} from "firebase-admin/app";
import {getFirestore,Timestamp,type Firestore} from "firebase-admin/firestore";
import {DEMO_PROJECT,canApplyMergeInDemo} from "../src/services/player/playerMergeSafety";
import {archiveFinal,restoreFinal,prepareFinal,FINAL_EPOCH_PATH} from "../src/server/player/PlayerCleanupMaintenance";
import {assertFinalContext} from "../src/server/player/PlayerCleanupMaintenanceGate";
import {fixture,competition} from "./player-cleanup-e7-fixture";

let db:Firestore,app:App;
const ctx={mode:"demo" as const};
beforeAll(async()=>{
 if(!canApplyMergeInDemo(process.env,DEMO_PROJECT)||process.env.LUDI_CLEANUP_FINAL_DEMO!=="1"||
  process.env.GCLOUD_PROJECT!==DEMO_PROJECT||process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:8188"||
  process.env.FIREBASE_AUTH_EMULATOR_HOST!=="127.0.0.1:9198")throw Error("FINAL DEMO ONLY");
 app=initializeApp({projectId:DEMO_PROJECT},"cleanup-final-test");db=getFirestore(app,"default");
 expect(await db.listCollections()).toHaveLength(0);
 await db.doc(FINAL_EPOCH_PATH).create({kind:"cleanup-public-epoch-v1",epoch:1});
});
afterAll(async()=>{if(db)await db.terminate();if(app)await deleteApp(app);});
test("reject production context and stale digest; archive and restore whole selection",async()=>{
 const x=fixture("final"),batch=db.batch();
 const z="cleanup-e4-fixture-e7-final-zero";
 const editPath="lineupAdminEdits/e7-final-edit";
 x.rows.push({path:"players/"+z,data:{firstName:"Mario",lastName:"Convocato",competitionId:competition,syntheticCleanupFixture:true}},
   {path:editPath,data:{matchId:x.mid,seasonId:x.sid,teamId:"home",side:"home",adminUid:"synthetic-admin",source:"ludi-control",createdAt:1,
     previousPlayerIds:[x.a,z,"registered"],nextPlayerIds:[x.b,"registered"],previousGoalkeeperId:null,nextGoalkeeperId:null,syntheticCleanupFixture:true}});
 const requestPath="lineupRequests/"+x.mid+"__home",lineupPath="matchLineups/"+x.mid;
 for(const r of x.rows.filter(r=>r.path===x.reportPath||r.path.startsWith(x.reportPath+"/versions/"))){
  const report=r.data.data as Record<string,unknown>;
  (report.performances as Record<string,unknown>).registered={playerId:"registered",teamId:"home",status:"rated",goalsConceded:0};
 }
 const actualKeeper={kind:"roster",playerId:"registered",name:"Portiere Effettivo"};
 const callup={teamId:"home",status:"published",playerIds:[x.a,x.b,z,"registered"],goalkeeperId:z,goalkeeper:actualKeeper,guestPlayers:[],pendingGoalkeeper:false};
 x.rows.push({path:requestPath,data:{...callup,matchId:x.mid,seasonId:x.sid,side:"home",pendingPlayerConfirmation:null,pendingLineupEdit:null,unresolvedLabels:[],syntheticCleanupFixture:true}},
  {path:lineupPath,data:{matchId:x.mid,seasonId:x.sid,home:structuredClone(callup),away:{teamId:"away",status:"published",playerIds:["away-registered"],goalkeeperId:"away-registered"},syntheticCleanupFixture:true}});
 const missingMid=x.mid+"-missing-attendance",missingPath="matchReports/"+missingMid;
 const missingData={matchId:missingMid,status:"played",homePresentPlayerIds:["registered"],awayPresentPlayerIds:[],
  mvpPlayerId:"registered",performances:{[x.b]:{playerId:x.b,teamId:"home",role:"Difensore",status:"rated",vote:6.5,goals:0,assists:0,yellowCards:0,redCards:0}},goals:[]};
 const missingOuter={matchId:missingMid,seasonId:x.sid,status:"published",data:missingData,syntheticCleanupFixture:true};
 x.rows.push({path:"matches/"+missingMid,data:{seasonId:x.sid,status:"played",homeTeamId:"home",awayTeamId:"away",syntheticCleanupFixture:true}},
  {path:missingPath,data:missingOuter},
  {path:missingPath+"/versions/1",data:{...missingOuter,data:{...missingData,homePresentPlayerIds:[x.b,"registered"]}}});
 const approvedPath="lineupRosterSuggestions/"+x.mid+"__home__guest-a",pendingPath="lineupRosterSuggestions/"+x.mid+"__home__guest-b";
 for(const [path,id,guestId,status] of [[approvedPath,x.a,"guest-a","approved"],[pendingPath,x.b,"guest-b","pending"]]){
  x.rows.push({path,data:{matchId:x.mid,seasonId:x.sid,teamId:"home",side:"home",requestId:x.mid+"__home",guestPlayerId:guestId,name:"Synthetic guest",playerId:id,status,syntheticCleanupFixture:true}});
 }
 const quizWeek="gamesQuizWeeks/fixture-week",quizPath=quizWeek+"/questions/q4";
 const quizQuestion={id:"q4",kind:"multiple_choice",challengeType:"stats_challenge",questionFamily:"goals",
  prompt:"Chi e il capocannoniere?",answers:["Terzo","Quarto","Altro","Ospite"],correctAnswerIndex:0,
  explanation:"Terzo e in testa",fingerprint:"goals|terzo",points:100,
  sourceSnapshot:{playerIds:[x.a,"registered",x.b],facts:{value:9}},syntheticCleanupFixture:true};
 x.rows.push({path:quizWeek,data:{status:"published",startsAt:Timestamp.fromDate(new Date("2020-10-22T08:00:00Z")),endsAt:Timestamp.fromDate(new Date("2020-10-29T01:00:00Z")),syntheticCleanupFixture:true}},
  {path:quizPath,data:quizQuestion});
 const ids=[x.a,x.b,z];
 for(const r of x.rows)batch.create(db.doc(r.path),r.data);
 await batch.commit();
 expect(()=>assertFinalContext(db,{mode:"production"})).toThrow();
 const p=await prepareFinal(db,ctx,competition,ids);
 expect(p.appearances.map(a=>a.count)).toEqual([1,2,0]);
 expect(p.productionWriteAuthorized).toBe(false);
 await expect(archiveFinal(db,ctx,competition,ids,"a".repeat(64))).rejects.toThrow("FINAL_PLAN_CHANGED");
 expect((await db.doc(FINAL_EPOCH_PATH).get()).get("epoch")).toBe(1);
 expect((await db.doc("players/"+x.a).get()).exists).toBe(true);
 const result=await archiveFinal(db,ctx,competition,[z,x.b,x.a],p.digest);
 expect(result.batchId).toBe(p.batchId);
 expect((await db.doc("players/"+x.a).get()).exists).toBe(false);
 expect((await db.doc("players/"+x.b).get()).exists).toBe(false);
 expect((await db.doc("players/"+z).get()).exists).toBe(false);
 const edit=(await db.doc(editPath).get()).data()!;
 expect(edit.previousPlayerIds[2]).toBe("registered");
 expect(edit.nextPlayerIds[1]).toBe("registered");
 expect(edit.cleanupArchivedLineupRefs).toHaveLength(3);
 expect(JSON.stringify(edit)).not.toContain(z);
 const request=(await db.doc(requestPath).get()).data()!,lineup=(await db.doc(lineupPath).get()).data()!;
 expect(request.playerIds).toEqual(["registered"]);
 expect(request.goalkeeperId).toBe("registered");
 expect(request.goalkeeper).toEqual(actualKeeper);
 expect(request.cleanupArchivedCallups).toHaveLength(3);
 expect(lineup.home.playerIds).toEqual(["registered"]);
 expect(lineup.home.goalkeeperId).toBe("registered");
 expect(lineup.home.goalkeeper).toEqual(actualKeeper);
 expect(lineup.home.cleanupArchivedCallups).toHaveLength(3);
 expect(lineup.away).toEqual({teamId:"away",status:"published",playerIds:["away-registered"],goalkeeperId:"away-registered"});
 expect(JSON.stringify(request)).not.toContain(z);
 expect(JSON.stringify(lineup)).not.toContain(z);
 expect((await db.doc(FINAL_EPOCH_PATH).get()).get("epoch")).toBe(2);
 expect(JSON.stringify((await db.doc(x.reportPath).get()).data())).not.toContain(x.a);
 const missing=(await db.doc(missingPath).get()).get("data");
 expect(missing.homePresentPlayerIds).toEqual(["registered"]);
 expect(Object.values(missing.performances)).toHaveLength(1);
 expect(JSON.stringify(missing.performances)).not.toContain(x.b);
 expect((await db.doc(approvedPath).get()).get("status")).toBe("approved");
 expect((await db.doc(pendingPath).get()).get("status")).toBe("cancelled");
 expect((await db.doc(approvedPath).get()).get("playerId")).toBeUndefined();
 expect((await db.doc(pendingPath).get()).get("playerId")).toBeUndefined();
 const quiz=(await db.doc(quizPath).get()).data()!,sourceIds=quiz.sourceSnapshot.playerIds;
 expect(sourceIds).toHaveLength(3);
 expect(sourceIds[0]).toMatch(/^archived-quiz-source-[a-f0-9]{64}$/);
 expect(sourceIds[1]).toBe("registered");
 expect(sourceIds[2]).toMatch(/^archived-quiz-source-[a-f0-9]{64}$/);
 expect(sourceIds[0]).not.toBe(sourceIds[2]);
 expect(quiz).toEqual({...quizQuestion,sourceSnapshot:{...quizQuestion.sourceSnapshot,playerIds:sourceIds}});
 await restoreFinal(db,ctx,ids);
 for(const r of x.rows)expect((await db.doc(r.path).get()).data()).toEqual(r.data);
 expect((await db.doc(result.auditPath).get()).get("status")).toBe("restored");
 expect((await db.doc(FINAL_EPOCH_PATH).get()).get("epoch")).toBe(3);
 expect((await db.doc("playerMergeLocks/global").get()).exists).toBe(false);
});
