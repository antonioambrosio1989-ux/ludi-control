import test from "node:test";
import assert from "node:assert/strict";
import {registerHooks} from "node:module";
import {readFileSync} from "node:fs";
registerHooks({resolve(s,c,n){if(s.startsWith(".")&&!s.endsWith(".ts")&&/\/(IndividualDeletion(?:SeasonWriteGuard|LineupWriteGuard)|MatchReportPlayerMergeGuard|MatchweekAwardsPlayerMergeGuard)\.ts$/.test(c.parentURL??""))return n(s+".ts",c);return n(s,c);}});
const {assertSeasonMatchReportReferencesAvailable:report}=await import("../src/services/match/MatchReportPlayerMergeGuard.ts");
const {assertSeasonMatchweekAwardReferencesAvailable:awards}=await import("../src/services/matchweek/MatchweekAwardsPlayerMergeGuard.ts");
const {collectLineupSeasonReferences:collect,assertLineupSeasonReferencesAvailable:lineup}=await import("../src/services/player/IndividualDeletionLineupWriteGuard.ts");
const {individualSeasonTombstonePath:path}=await import("../src/services/player/IndividualDeletionTombstone.ts");
const db={doc:path=>({path})};
const fixture=(markers=[])=>({getAll:async(...refs)=>refs.map(ref=>({ref,exists:markers.includes(ref.path)}))});
const sid="now",pid="player1";
test("B2 report tutte le posizioni, normalizzazione e altra stagione",async()=>{
 const entries=[{homePresentPlayerIds:[pid]},{awayPresentPlayerIds:[pid]},{performances:{[pid]:{}}},{performances:{other:{playerId:pid}}},{goals:[{scorerPlayerId:pid}]},{goals:[{assistPlayerId:pid}]},{mvpPlayerId:pid}];
 for(const row of entries){
  await assert.rejects(report(db,fixture([path(sid,pid)]),sid,row),/INDIVIDUAL_SEASON_ARCHIVED/);
  await report(db,fixture([path(sid,pid)]),"past",row);
 }
});
test("archiviati provvisori rimangono nel report, mai MVP; global marker resta bloccato",async()=>{
 const archived="__ludi_temp_lineup_guest__|team|archived-"+"a".repeat(64)+"|Attaccante|Nome";
 await report(db,fixture([path(sid,pid)]),sid,{homePresentPlayerIds:[archived],performances:{[archived]:{playerId:archived}}});
 await assert.rejects(report(db,fixture(),sid,{mvpPlayerId:archived}),/STALE_REPORT_PLAYER/);
 await assert.rejects(report(db,fixture(["playerMergeTombstones/"+pid]),sid,{mvpPlayerId:pid}),/STALE_REPORT_PLAYER/);
});
test("premi B2 inclusi GOTW, snapshot e liste; temporanei autentici restano ammessi",async()=>{
 for(const a of [{suggestedMvpPlayerId:pid},{confirmedMvpPlayerId:pid},{goalOfTheWeek:{playerId:pid}},{confirmedMvpPlayer:{playerId:pid}},{confirmedTeamOfWeekPlayers:[{playerId:pid}]},{suggestedLineup:{defenderPlayerIds:[pid]}},{confirmedLineup:{goalkeeperPlayerId:pid}}])
  await assert.rejects(awards(db,fixture([path(sid,pid)]),sid,a),/INDIVIDUAL_SEASON_ARCHIVED/);
 await awards(db,fixture([path(sid,pid)]),sid,{suggestedMvpPlayerId:"__ludi_temp_lineup_guest__|team|guest|Attaccante|Nome"});
});
test("formazione: riferimenti attivi deduplicati, storico non reinterpretato",async()=>{
 const v={playerIds:[pid],approvedGuestIds:["g"],guestPlayers:[{id:"g",playerId:"p2"}],goalkeeperId:pid,goalkeeper:{kind:"roster",playerId:pid},cleanupArchivedCallups:[{playerId:"history"}]};
 assert.deepEqual(collect(v),["g","p2",pid].sort());
 await assert.rejects(lineup(db,fixture([path(sid,"p2")]),sid,v),/INDIVIDUAL_SEASON_ARCHIVED/);
 await lineup(db,fixture([path(sid,"history")]),sid,v);
});
test("API protette chiamano solo wrapper stagionale e preservano i controlli preesistenti",()=>{
 const src=p=>readFileSync(new URL("../app/api/admin/"+p+"/route.ts",import.meta.url),"utf8");
 const r=src("match-report");
 assert.ok(r.includes("assertSeasonMatchReportReferencesAvailable(adminDb, tx, seasonId, existing.data)"));
 assert.ok(r.includes("assertSeasonMatchReportReferencesAvailable(adminDb, tx, seasonId, report)"));
 assert.ok(src("match-assists").includes("assertSeasonMatchReportReferencesAvailable(adminDb, tx, seasonId, plan.data)"));
 assert.ok(src("matchweek-awards").includes("assertSeasonMatchweekAwardReferencesAvailable(adminDb, tx, seasonId, after)"));
 assert.ok(src("matchweek-awards").includes("assertSeasonMatchweekAwardReferencesAvailable(adminDb, tx, String(data.seasonId),"));
 assert.equal((src("lineups").match(/await assertLineupSeasonReferencesAvailable\(/g)||[]).length,4);
});
