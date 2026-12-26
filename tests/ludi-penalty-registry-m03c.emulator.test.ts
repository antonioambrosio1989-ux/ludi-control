import { afterAll, beforeAll, expect, it } from "vitest";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { executePenaltyRegistryDemo } from "../src/server/standings/StandingsPenaltyRegistryDemo";
const project="demo-ludi-penalties-m03c";
if(process.env.LUDI_M03C_ISOLATED!=="1"||process.env.GCLOUD_PROJECT!==project||process.env.GOOGLE_CLOUD_PROJECT!==project||
   process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:18680") throw Error("Solo emulatore M03C.");
const app=initializeApp({projectId:project},"m03c");
const db=getFirestore(app,"default");
const season="league-one_2026-27", id="admin-a";
const ref=db.doc("standingsPenaltyPolicies/"+season);
const manual=(expectedRevision:number,points:number,teamId="a")=>({kind:"manual",expectedRevision,points,teamId});
const rule=(expectedRevision:number,lastMatches:number,pointsPerLoss:number)=>({kind:"automatic",expectedRevision,lastMatches,pointsPerLoss,confirmation:"CONFERMA REGOLA"});
beforeAll(async()=>{
  await db.doc("admins/"+id).set({active:true});
  await db.doc("seasons/"+season).set({competitionId:"league-one",status:"active",isCurrent:true,format:"single_round_robin"});
  for(const teamId of ["a","b"]) await db.doc("seasons/"+season+"/teamEntries/"+teamId).set({teamId,seasonId:season,status:"active"});
});
afterAll(async()=>{await db.terminate();await deleteApp(app);});
it("transazioni atomiche, registro revisioni, controllo admin e blocchi",async()=>{
  await expect(executePenaltyRegistryDemo(app,"not-admin",season,manual(0,2))).rejects.toThrow("FORBIDDEN");
  await db.doc("playerMergeLocks/global").set({active:true});
  await expect(executePenaltyRegistryDemo(app,id,season,manual(0,2))).rejects.toThrow("PLAYER_MERGE_BUSY");
  await db.doc("playerMergeLocks/global").delete();
  const results=await Promise.allSettled([executePenaltyRegistryDemo(app,id,season,manual(0,2)),
    executePenaltyRegistryDemo(app,id,season,manual(0,3))]);
  expect(results.filter(x=>x.status==="fulfilled")).toHaveLength(1);
  expect((await ref.get()).get("revision")).toBe(1);
  expect((await ref.collection("revisions").get()).size).toBe(1);
  await executePenaltyRegistryDemo(app,id,season,rule(1,3,2));
  await expect(executePenaltyRegistryDemo(app,id,season,rule(2,5,2))).rejects.toThrow();
  await expect(executePenaltyRegistryDemo(app,id,season,manual(2,2,"other"))).rejects.toThrow();
  await executePenaltyRegistryDemo(app,id,season,manual(2,0));
  expect((await ref.get()).data()).toEqual({revision:3,policy:{version:1,manual:[],automatic:{lastMatches:3,pointsPerLoss:2}}});
  expect((await ref.collection("revisions").get()).size).toBe(3);
  await db.doc("seasons/"+season).update({regularSeasonClosed:true});
  await expect(executePenaltyRegistryDemo(app,id,season,manual(3,2))).rejects.toThrow("Stagione non modificabile");
  expect((await ref.get()).get("revision")).toBe(3);
});
