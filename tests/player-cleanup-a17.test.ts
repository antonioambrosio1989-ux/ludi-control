import {test,expect} from "vitest";
import type {Firestore} from "firebase-admin/firestore";
import {createHash} from "node:crypto";
import {loadCleanupDisplayNames} from "../src/server/player/PlayerCleanupDisplayNames";
import {cleanupElapsed,parseCleanupDisplayNames,parseDispatchDetail} from "../src/services/player/PlayerCleanupAsyncClient";

const playerId="player-a",binding={competitionId:"league-one",playerIds:[playerId],action:"restore" as const,planDigest:"a".repeat(64)};
const batchId="batch-"+createHash("sha256").update(JSON.stringify([playerId])).digest("hex");
const stamp={isEqual:(other:unknown)=>other===stamp};
function fake({existing=true,badPath=false,altered=false,wrongCompetition=false}:{
 existing?:boolean;badPath?:boolean;altered?:boolean;wrongCompetition?:boolean;
}={}){
 const b={path:badPath?"players/other":"players/"+playerId,before:{firstName:"Simone",lastName:"Esposito",privateField:"must not leak"}};
 const backup={exists:true,createTime:stamp,updateTime:altered?{isEqual:()=>false}:stamp,get:(k:keyof typeof b)=>b[k]};
 const a={kind:"cleanup-final-v1",status:"completed",batchId,competitionId:wrongCompetition?"other":"league-one",playerIds:[playerId],changes:[{path:"players/"+playerId,removed:true}]};
 const audit={exists:existing,createTime:stamp,get:(k:keyof typeof a)=>a[k],ref:{collection:(c:string)=>{expect(c).toBe("backups");return {doc:(n:string)=>{expect(n).toBe("0");return {get:async()=>backup};}};}}};
 return {doc:(path:string)=>{if(path.startsWith("playerCleanupFinalAudits/")){expect(path).toBe("playerCleanupFinalAudits/"+batchId);return {get:async()=>audit};}return {path};},getAll:async()=>[{id:playerId,data:()=>({firstName:"Simone",lastName:"Esposito"})}]} as unknown as Firestore;
}
test("historical name from matching immutable backup; no other fields leave server",async()=>{
 expect(await loadCleanupDisplayNames(fake(),binding)).toEqual([{playerId,name:"Esposito Simone"}]);
 for(const x of [{badPath:true},{altered:true},{wrongCompetition:true},{existing:false}])
  expect(await loadCleanupDisplayNames(fake(x),binding)).toEqual([]);
});
test("archive preview can use active profile, restore cannot substitute it",async()=>{
 expect(await loadCleanupDisplayNames(fake({existing:false}),{...binding,action:"archive"})).toEqual([{playerId,name:"Esposito Simone"}]);
 expect(await loadCleanupDisplayNames(fake({existing:false}),binding)).toEqual([]);
});
test("display labels are bounded and strictly scoped; elapsed time never fabricates percentage",()=>{
 expect(parseCleanupDisplayNames([{playerId,name:"Esposito Simone"}],[playerId])).toEqual([{playerId,name:"Esposito Simone"}]);
 expect(parseCleanupDisplayNames([{playerId:"other",name:"Other"}],[playerId])).toEqual([]);
 expect(parseCleanupDisplayNames([{playerId,name:"a".repeat(322)}],[playerId])).toEqual([]);
 expect(parseCleanupDisplayNames([{playerId,name:"One"},{playerId,name:"Two"}],[playerId,"b"])).toEqual([]);
 expect(cleanupElapsed(1000,342000)).toBe("5 min 41 s");
 expect(cleanupElapsed(1000,0)).toBe("0 min 00 s");
});
test("display metadata cannot change selection or authorization",()=>{
 const jobId="00000000-0000-4000-8000-000000000001",planDigest=binding.planDigest;
 const request={jobId,phase:"prepare",status:"succeeded",launchState:"bound",createdAtMs:1000,expiresAtMs:1201000,productionWriteAuthorized:true,result:{status:"awaiting_confirmation",planDigest,changedDocuments:1}};
 const job={jobId,action:"restore",planDigest,status:"awaiting_confirmation",createdAtMs:1000,expiresAtMs:601000};
 const data={demoOnly:false,productionWriteAuthorized:true,request,authoritative:{job,binding},playerNames:[{playerId:"other",name:"Other"}]};
 const detail=parseDispatchDetail(data,jobId,"prepare",true);
 expect(detail.playerNames).toEqual([]);
 expect(detail.authoritative?.binding).toEqual(binding);
 expect(()=>parseDispatchDetail({...data,productionWriteAuthorized:false},jobId,"prepare",true)).toThrow();
});
