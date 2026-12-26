import { afterAll, beforeAll, expect, it } from "vitest";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { getOfficialPenaltyStandings } from "../src/server/standings/OfficialPenaltyStandingsServer";
import { selectClosureStandings, getTitlePlayoffCandidateTeamIds } from "../src/services/season/PenaltyAwareSeasonClosure";
const project="demo-ludi-penalties-m03d3a";
if(process.env.LUDI_M03D3A_ISOLATED!=="1"||process.env.GCLOUD_PROJECT!==project||process.env.GOOGLE_CLOUD_PROJECT!==project||
   process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:18680"||process.env.VERCEL||process.env.CLOUD_RUN_JOB)throw Error("Solo emulatore M03D3A");
const app=initializeApp({projectId:project},"m03d3a");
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
 ] as const) await db.doc("matches/"+id).set({seasonId:sid,homeTeamId,awayTeamId,date,time:"20:30",status,published,matchweek:id==="bc"?2:1});
 await db.doc("matchReports/ab").set({matchId:"ab",status:"published",data:{matchId:"ab",status:"played",homeScore:0,awayScore:2}});
 await db.doc("matchReports/bc").set({matchId:"bc",seasonId:sid,status:"published",data:{matchId:"bc",status:"walkover",homeScore:0,awayScore:6,walkoverWinnerTeamId:"c"}});
});
afterAll(async()=>{await db.terminate();await deleteApp(app);});

it("classifica ufficiale da snapshot reale: legacy, punti netti, revoca e fail closed",async()=>{
 expect(await getOfficialPenaltyStandings(db,sid)).toBeNull();
 expect((await registry.get()).exists).toBe(false);
 await registry.set({revision:1,policy});
 const standings=(await getOfficialPenaltyStandings(db,sid,true))!;
 expect(standings.history?.map(h=>[h.matchweek,h.rows.find(r=>r.teamId==="b")?.points])).toEqual([[0,-2],[1,1],[2,-2]]);
 expect(standings.rows.map(r=>[r.teamId,r.points,r.penaltyPoints??0])).toEqual([["c",3,0],["a",0,0],["b",-2,5]]);
 expect(standings.movement.b).toBe("down");
 await db.doc("matches/bc").update({status:"played"});
 await db.doc("matchReports/bc").update({"data.status":"played"});
 expect((await getOfficialPenaltyStandings(db,sid))!.rows.find(r=>r.teamId==="b")?.penaltyPoints).toBe(2);
 expect((await registry.get()).data()).toEqual({revision:1,policy});
 expect((await registry.collection("revisions").get()).empty).toBe(true);
 const incomplete=(await getOfficialPenaltyStandings(db,sid,true))!;
 expect(()=>selectClosureStandings(incomplete,["a","b","c"],()=>[])).toThrow("calendario effettivo non completo");
 await db.doc("matches/ac").update({status:"played",date:"2026-10-15",published:true});
 await db.doc("matchReports/ac").set({seasonId:sid,matchId:"ac",status:"published",data:{matchId:"ac",status:"played",homeScore:3,awayScore:0}});
 const complete=(await getOfficialPenaltyStandings(db,sid,true))!;
 expect(complete.roundsPerPair).toBe(1);
 expect(complete.eligibleTeamIds).toEqual(["a","b","c"]);
 const officialRows=selectClosureStandings(complete,["a","b","c"],()=>[]);
 expect(officialRows.map(r=>[r.teamId,r.points])).toEqual([["c",3],["a",3],["b",1]]);
 expect(getTitlePlayoffCandidateTeamIds(officialRows)).toEqual(["c","a"]);
 await db.doc("matchReports/invalid").set({seasonId:sid,matchId:"invalid",status:"published",data:{matchId:"invalid",status:"played",homeScore:1,awayScore:0}});
 await expect(getOfficialPenaltyStandings(db,sid)).rejects.toThrow("Tabellino orfano");
});
