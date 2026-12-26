import { afterAll, beforeAll, expect, it } from "vitest";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { executePenaltyAdmin, penaltyAdminWritesEnabled } from "../src/server/standings/PenaltyAdminService";
const project="demo-ludi-penalties-m03d2";
if(process.env.LUDI_M03D2_ISOLATED!=="1"||process.env.GCLOUD_PROJECT!==project||process.env.GOOGLE_CLOUD_PROJECT!==project||
   process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:18680"||process.env.VERCEL||process.env.CLOUD_RUN_JOB)throw Error("Solo emulatore M03D2");
const app=initializeApp({projectId:project},"m03d2");
const db=getFirestore(app,"default");
const sid="league-one_2026-27", season=db.doc("seasons/"+sid), registry=db.doc("standingsPenaltyPolicies/"+sid);

beforeAll(async()=>{
 await season.set({competitionId:"league-one",format:"single_round_robin",status:"active",isCurrent:true});
 await db.doc("admins/admin1").set({active:true});
 for(const id of ["a","b","c"]){await season.collection("teamEntries").doc(id).set({teamId:id,status:"active"});await db.doc("teams/"+id).set({name:id});}
 for(const [id,homeTeamId,awayTeamId,date,status,published] of [
  ["ab","a","b","2026-10-01","played",true],
  ["bc","b","c","2026-10-08","walkover",true],
  ["ac","a","c","","postponed",false]
 ] as const) await db.doc("matches/"+id).set({seasonId:sid,homeTeamId,awayTeamId,date,time:"20:30",status,published,matchweek:1});
 await db.doc("matchReports/ab").set({matchId:"ab",status:"published",data:{matchId:"ab",status:"played",homeScore:0,awayScore:2}});
 await db.doc("matchReports/bc").set({matchId:"bc",seasonId:sid,status:"published",data:{matchId:"bc",status:"walkover",homeScore:0,awayScore:6,walkoverWinnerTeamId:"c"}});
});
afterAll(async()=>{await db.terminate();await deleteApp(app);});

const scope={seasonId:sid,competitionId:"league-one"};
const call=(raw:object,uid="admin1")=>executePenaltyAdmin(db,uid,{...scope,...raw});
const manual={kind:"manual",expectedRevision:0,teamId:"b",points:2};
const auto={kind:"automatic",expectedRevision:1,lastMatches:1,pointsPerLoss:3,confirmation:"CONFERMA REGOLA"};
it("autorizzazione, anteprime, concorrenza, registro immutabile e revoca automatica",async()=>{
 expect(penaltyAdminWritesEnabled()).toBe(true);
 await expect(call({action:"inspect"},"outsider")).rejects.toThrow("FORBIDDEN");
 await expect(call({action:"inspect",competitionId:"other"})).rejects.toThrow("SCOPE_MISMATCH");
 const initial=await call({action:"inspect"});expect(initial.state.teams).toHaveLength(3);
 const p=(await call({action:"preview",command:manual})).preview!;
 expect(p.deductions).toEqual([{teamId:"b",points:2}]);expect((await registry.get()).exists).toBe(false);
 const commit={action:"commit",command:manual,token:p.token,approval:"CONFERMA"};
 delete process.env.LUDI_M03D2_ISOLATED;
 try{await expect(call(commit)).rejects.toThrow("PENALTY_WRITES_DISABLED");}finally{process.env.LUDI_M03D2_ISOLATED="1";}
 await db.doc("matches/ab").update({date:"2026-10-02"});
 await expect(call(commit)).rejects.toThrow("PREVIEW_STALE");
 const fresh=(await call({action:"preview",command:manual})).preview!;
 await db.doc("matchPublicationLocks/ab").set({busy:true});
 await expect(call({...commit,token:fresh.token})).rejects.toThrow("SPORTING_BUSY");
 await db.doc("matchPublicationLocks/ab").delete();
 const saved=await call({...commit,token:fresh.token});expect(saved.state.registry.revision).toBe(1);
 expect((await registry.collection("revisions").doc("1").get()).get("actorUid")).toBe("admin1");
 await expect(call({...commit,token:fresh.token})).rejects.toThrow();
 const ap=(await call({action:"preview",command:auto})).preview!;
 expect(ap.deductions).toEqual([{teamId:"b",points:5}]);
 await call({action:"commit",command:auto,token:ap.token,approval:"CONFERMA REGOLA"});
 await expect(call({action:"preview",command:{...auto,expectedRevision:2,lastMatches:2}})).rejects.toThrow();
 await db.doc("matches/bc").update({status:"played"});
 await db.doc("matchReports/bc").update({"data.status":"played"});
 expect((await call({action:"inspect"})).state.deductions).toEqual([{teamId:"b",points:2}]);
 expect((await registry.get()).get("revision")).toBe(2);
 expect((await registry.collection("revisions").get()).size).toBe(2);
 await db.doc("admins/admin1").update({active:false});
 await expect(call({action:"inspect"})).rejects.toThrow("FORBIDDEN");
});
