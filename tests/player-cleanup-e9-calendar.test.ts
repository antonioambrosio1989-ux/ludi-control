import { test } from "vitest";
import assert from "node:assert/strict";
import type { Firestore } from "firebase-admin/firestore";
import { applyMatchDisplayInversion, buildMatchInversionPatch } from "../src/server/calendar/MatchDisplayInversion";
const command={matchId:"m",seasonId:"s",homeTeamId:"home",awayTeamId:"away",expectedInverted:false,inverted:true};
const match={seasonId:"s",homeTeamId:"home",awayTeamId:"away",status:"played",homeScore:2,awayScore:1};
const season={status:"active"};
function mockDb(locked:boolean,failRead=false){
 const trace:string[]=[],updates:unknown[]=[];
 const db={
   doc:(path:string)=>path,
   collection:(name:string)=>({doc:(id:string)=>name+"/"+id}),
   runTransaction:async(fn:(tx:unknown)=>Promise<unknown>)=>fn({
     get:async(path:string)=>{
       trace.push(path);
       if(path==="playerMergeLocks/global"){
         if(failRead)throw Error("READ_FAILED");
         return {exists:locked};
       }
       return {exists:true,data:()=>path==="matches/m"?match:season};
     },
     update:(ref:string,data:unknown)=>updates.push({ref,data}),
   }),
 } as unknown as Firestore;
 return {db,trace,updates};
}
test("a player operation blocks inversion before other reads and writes",async()=>{
 const x=mockDb(true);
 await assert.rejects(applyMatchDisplayInversion(x.db,command,()=>true),/PLAYER_MERGE_BUSY/);
 assert.deepEqual(x.trace,["playerMergeLocks/global"]);assert.deepEqual(x.updates,[]);
});
test("unreadable lock fails closed",async()=>{
 const x=mockDb(false,true);
 await assert.rejects(applyMatchDisplayInversion(x.db,command,()=>true),/READ_FAILED/);
 assert.deepEqual(x.updates,[]);
});
test("unlocked inversion updates presentation only",async()=>{
 const x=mockDb(false);
 await applyMatchDisplayInversion(x.db,command,()=>true);
 assert.equal(x.trace[0],"playerMergeLocks/global");
 assert.deepEqual(x.updates,[{ref:"matches/m",data:{displayInverted:true}}]);
 assert.deepEqual(buildMatchInversionPatch(command,match,season),{displayInverted:true});
});
test("disabled operation cannot read or write",async()=>{
 const x=mockDb(false);
 await assert.rejects(applyMatchDisplayInversion(x.db,command,()=>false),/non autorizzata/);
 assert.deepEqual(x.trace,[]);assert.deepEqual(x.updates,[]);
});
