import test from "node:test";
import assert from "node:assert/strict";
import {registerHooks} from "node:module";
import {readFileSync} from "node:fs";
registerHooks({resolve(s,c,n){if(c.parentURL?.endsWith("/IndividualDeletionSeasonWriteGuard.ts")&&s==="./IndividualDeletionTombstone")return n(s+".ts",c);return n(s,c);}});
const {assertSeasonPlayerWritesAvailable:guard}=await import("../src/services/player/IndividualDeletionSeasonWriteGuard.ts");
const {individualSeasonTombstonePath:path}=await import("../src/services/player/IndividualDeletionTombstone.ts");
const db={doc:path=>({path})};
function fixture(markers=[],mode="ok"){
 const calls=[];
 const tx={getAll:async(...refs)=>{calls.push(refs.map(r=>r.path));if(mode==="error")throw Error("READ_FAILED");if(mode==="missing")return [];return refs.map(ref=>({ref,exists:markers.includes(ref.path)}));}};
 return {tx,calls};
}
test("lettura transazionale batched e deduplicata; stagione diversa consentita",async()=>{
 const {tx,calls}=fixture([path("now","p1")]);
 await guard(db,tx,"past",["p1","p1","p2"]);
 assert.deepEqual(calls,[[path("past","p1"),path("past","p2")]]);
});
test("marcatore presente blocca tutto il batch, anche senza payload valido",async()=>{
 const {tx}=fixture([path("now","p1")]);
 await assert.rejects(guard(db,tx,"now",["p2","p1"]),/INDIVIDUAL_SEASON_ARCHIVED/);
});
test("lettura fallita o risposta incompleta non autorizzano scritture",async()=>{
 for(const [mode,error] of [["error",/READ_FAILED/],["missing",/INDIVIDUAL_SEASON_GUARD_READ/]]){
  await assert.rejects(guard(db,fixture([],mode).tx,"now",["p1"]),error);
 }
});
test("identificativi non validi non autorizzati, lista vuota non legge documenti",async()=>{
 const {tx,calls}=fixture();
 await assert.rejects(guard(db,tx,"bad/season",["p1"]),/E1_TOMBSTONE/);
 await assert.rejects(guard(db,tx,"now",["bad/id"]),/E1_TOMBSTONE/);
 await assert.rejects(guard(db,tx,"bad/season",[]),/E1_TOMBSTONE/);
 await guard(db,tx,"now",[]);
 assert.deepEqual(calls,[]);
});
const source=p=>readFileSync(new URL("../"+p,import.meta.url),"utf8");
test("iscrizione singola, bulk, rimozione e ospite leggono guard nella transazione",()=>{
 const s=source("app/api/admin/season-roster-registry/route.ts");
 for(const call of ["input.seasonId, [input.playerId]","seasonId, inputs.map(x => x.playerId)","seasonId, [playerId]","seasonId as string, [playerId]"])
  assert.ok(s.includes("await assertSeasonPlayerWritesAvailable(adminDb, tx, "+call+");"),call);
 assert.ok(s.includes("code === SEASON_ARCHIVED_CODE ? SEASON_ARCHIVED_MESSAGE"));
});
test("reinserimento e svincolo, importazione/sostituzione/modifica/rimozione finali: guard presente",()=>{
 const r=source("app/api/admin/roster-membership/route.ts");
 assert.ok(r.includes("await assertSeasonPlayerWritesAvailable(adminDb, tx, seasonId, [playerId]);"));
 assert.ok(r.includes("[SEASON_ARCHIVED_CODE]: SEASON_ARCHIVED_MESSAGE"));
 const f=source("src/services/final-stage/finalStageRosterDemo.ts");
 for(const call of ["seasonId, [...seen]","seasonId, removed.map(d => d.get(\"playerId\"))","request.seasonId, [playerId]"])
  assert.ok(f.includes("await assertSeasonPlayerWritesAvailable(db, tx, "+call+");"),call);
 assert.ok(source("src/services/final-stage/finalStageRosterDemoApi.ts").includes('code === "INDIVIDUAL_SEASON_ARCHIVED"'));
});
