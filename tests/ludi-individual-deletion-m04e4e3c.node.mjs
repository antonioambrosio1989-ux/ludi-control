import test from "node:test";
import assert from "node:assert/strict";
import {registerHooks} from "node:module";
import {readFileSync} from "node:fs";
registerHooks({resolve(s,c,n){if(s.startsWith(".")&&!s.endsWith(".ts")&&/IndividualVotingSeasonWriteGuard\.ts$/.test(c.parentURL??""))return n(s+".ts",c);return n(s,c);}});
const {assertVotingSeasonReferencesCurrent:guard}=await import("../src/server/games/IndividualVotingSeasonWriteGuard.ts");
const {individualSeasonTombstonePath:path}=await import("../src/services/player/IndividualDeletionTombstone.ts");
const db={doc:path=>({path})};
const fixture=(markers=[])=>({getAll:async(...refs)=>refs.map(ref=>({ref,exists:markers.includes(ref.path)}))});
test("B2: blocca solo la stagione archiviata e non le altre",async()=>{
 await assert.rejects(guard(db,fixture([path("current","p")]),"current",["p"]),/INDIVIDUAL_SEASON_ARCHIVED/);
 await guard(db,fixture([path("current","p")]),"past",["p"]);
 await guard(db,fixture([path("current","p")]),"current",["q"]);
});
test("deduplica, marker assente letto, lettura incompleta o fallita blocca",async()=>{
 await guard(db,{getAll:async(...refs)=>{assert.equal(refs.length,1);return refs.map(ref=>({ref,exists:false}));}},"current",["p","p"]);
 await assert.rejects(guard(db,{getAll:async()=>[]},"current",["p"]),/GUARD_READ/);
 await assert.rejects(guard(db,{getAll:async()=>{throw Error("READ_FAILED")}},"current",["p"]),/READ_FAILED/);
 await assert.rejects(guard(db,fixture(),"",["p"]),/TOMBSTONE/);
});
test("guard collegato a configurazione, pubblicazione, voto e premio",()=>{
 const read=p=>readFileSync(new URL("../src/server/games/"+p,import.meta.url),"utf8");
 const b=read("voting/BuildXiServer.ts"),g=read("PlayerMergeGameWriteGuard.ts"),a=read("voting/BestOfMonthVotingService.ts");
 assert.ok(g.includes("await assertVotingSeasonReferencesCurrent(db, reader, seasonId, unique)"));
 assert.ok(g.includes("STALE_VOTING_PLAYER"));
 assert.equal((b.match(/await assertVotingReferencesCurrent\(/g)||[]).length,13);
 assert.ok(b.includes("buildXiPublicationCandidates.map(candidate => candidate.playerId), poll.seasonId"));
 assert.ok(b.includes("award.candidates.filter(candidate => candidate.id === optionId).map(candidate => candidate.playerId), poll.seasonId"));
 assert.ok(a.includes("await assertVotingReferencesCurrent(adminDb, transaction, [winnerPlayerId], currentPoll.seasonId)"));
});
