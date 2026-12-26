import { afterAll, beforeAll, expect, it } from "vitest";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { getOfficialPenaltyProjection } from "../src/server/standings/OfficialPenaltySnapshotServer";
const project="demo-ludi-penalties-m03d1";
if(process.env.LUDI_M03D1_ISOLATED!=="1"||process.env.GCLOUD_PROJECT!==project||process.env.GOOGLE_CLOUD_PROJECT!==project||
   process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:18680"||process.env.VERCEL||process.env.CLOUD_RUN_JOB)throw Error("Solo emulatore M03D1");
const app=initializeApp({projectId:project},"m03d1");
const db=getFirestore(app,"default");
const sid="league-one_2026-27", season=db.doc("seasons/"+sid), registry=db.doc("standingsPenaltyPolicies/"+sid);
const policy={version:1 as const,manual:[{teamId:"b",points:2}],automatic:{lastMatches:1,pointsPerLoss:3}};
beforeAll(async()=>{
 await season.set({competitionId:"league-one",format:"single_round_robin"});
 for(const id of ["a","b","c"])await season.collection("teamEntries").doc(id).set({teamId:id,status:"active"});
 for(const [id,homeTeamId,awayTeamId,date,status,published] of [
  ["ab","a","b","2026-10-01","played",true],
  ["bc","b","c","2026-10-08","walkover",true],
  ["ac","a","c","","postponed",false]
 ] as const) await db.doc("matches/"+id).set({seasonId:sid,homeTeamId,awayTeamId,date,time:"20:30",status,published,matchweek:1});
 await db.doc("matchReports/ab").set({matchId:"ab",status:"published",data:{matchId:"ab",status:"played",homeScore:0,awayScore:2}});
 await db.doc("matchReports/bc").set({matchId:"bc",seasonId:sid,status:"published",data:{matchId:"bc",status:"walkover",homeScore:0,awayScore:6,walkoverWinnerTeamId:"c"}});
});
afterAll(async()=>{await db.terminate();await deleteApp(app);});
it("snapshot transazionale, zero policy, preview, report legacy e revoca senza mutare registro",async()=>{
 expect((await getOfficialPenaltyProjection(db,sid)).deductions).toEqual([]);
 expect((await registry.get()).exists).toBe(false);
 expect((await getOfficialPenaltyProjection(db,sid,policy)).deductions).toEqual([{teamId:"b",points:5}]);
 expect((await registry.get()).exists).toBe(false);
 await registry.set({revision:1,policy});
 expect((await getOfficialPenaltyProjection(db,sid)).deductions).toEqual([{teamId:"b",points:5}]);
 await db.doc("matches/bc").update({status:"played"});
 await db.doc("matchReports/bc").update({"data.status":"played"});
 expect((await getOfficialPenaltyProjection(db,sid)).deductions).toEqual([{teamId:"b",points:2}]);
 expect((await registry.get()).data()).toEqual({revision:1,policy});
 await db.doc("matchReports/invalid").set({seasonId:sid,matchId:"invalid",status:"published",data:{matchId:"invalid",status:"played",homeScore:1,awayScore:0}});
 await expect(getOfficialPenaltyProjection(db,sid)).rejects.toThrow("Tabellino orfano");
});
