import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildFinalStageAttendance } from '../src/services/final-stage/FinalStageAttendance.ts';
const fixture=(id, options={})=>({id,seasonId:'s',homeTeamId:'a',awayTeamId:'b',status:'played',...options});
const perf=(id, status, vote, teamId='a')=>({playerId:id,teamId,status,vote});
const report=(id, options={}, meta={})=>({matchId:id,seasonId:'s',status:'published',version:1,data:{matchId:id,status:'played',homePresentPlayerIds:['p'],awayPresentPlayerIds:[],performances:{p:perf('p','rated',7)},...options},...meta});
const counts=(matches,reports,team='a',id='p')=>buildFinalStageAttendance('s',matches,reports).byTeam.get(team)?.get(id);
test('rated, explicit SV, and actual walkover presence: one each',()=>{
 const matches=[fixture('a'),fixture('b'),fixture('c',{status:'walkover'})];
 const reports=[report('a'),report('b',{performances:{p:perf('p','sv',5)}}),report('c',{status:'walkover',walkoverWinnerTeamId:'a'})];
 assert.deepEqual(counts(matches,reports),{p:1,sv:2,total:3});
});
test('absent, temporary, drafts, cancelled, finals and other season excluded',()=>{
 const ms=[fixture('a'),fixture('b',{status:'cancelled'}),fixture('c',{matchType:'titlePlayoff'}),fixture('d',{seasonId:'x'}),fixture('e',{status:'scheduled'}),fixture('f')];
 const rs=[report('a',{homePresentPlayerIds:['__ludi_temp_gk__|x']}),report('b'),report('c'),report('d'),report('e',{}, {status:'draft'}),report('f',{}, {status:'draft'})];
 const r=buildFinalStageAttendance('s',ms,rs);
 assert.equal(r.byTeam.get('a')?.size,0);
 assert(r.incompleteTeams.has('a')); // concluded without published report
});
test('same side duplicate counts once, latest version only, no mutation',()=>{
 const ms=[fixture('a')];
 const rs=[report('a',{homePresentPlayerIds:['p','p']},{version:2}),report('a',{performances:{p:perf('p','sv')}},{version:1})];
 const before=JSON.stringify([ms,rs]);
 assert.deepEqual(counts(ms,rs),{p:1,sv:0,total:1});
 assert.equal(JSON.stringify([ms,rs]),before);
});
test('team isolation, SV without vote, legacy season id',()=>{
 const r=report('a',{homePresentPlayerIds:[],awayPresentPlayerIds:['p'],performances:{p:perf('p','rated',undefined,'b')}},{seasonId:undefined});
 assert.deepEqual(counts([fixture('a')],[r],'b'),{p:0,sv:1,total:1});
 assert.equal(counts([fixture('a')],[r]),undefined);
});
test('walkover losing team gets no attendance, malformed winner flagged',()=>{
 const m=fixture('a',{status:'walkover'});
 const d={status:'walkover',homePresentPlayerIds:['p'],awayPresentPlayerIds:['q'],walkoverWinnerTeamId:'a'};
 assert.equal(counts([m],[report('a',d)],'b','q'),undefined);
 assert(buildFinalStageAttendance('s',[m],[report('a',{...d,walkoverWinnerTeamId:'x'})]).incompleteTeams.has('a'));
});
test('inconsistencies are not displayed as zero: missing report, wrong side, double side',()=>{
 for (const reports of [[],[report('a',{awayPresentPlayerIds:['p']})],[report('a',{performances:{p:perf('p','rated',7,'b')}})]])
   assert(buildFinalStageAttendance('s',[fixture('a')],reports).incompleteTeams.has('a'));
});
test('season/refresh keyed UI, read-only attendance loader, manual save retained',()=>{
 const s=fs.readFileSync(new URL('../components/admin/final-stage/AdminFinalStageRostersScreen.tsx',import.meta.url),'utf8');
 assert.match(s,/attendance\?\.seasonId === currentSeasonId/);
 assert.match(s,/attendance\?\.revision === attendanceRevision/);
 assert.match(s,/if \(!active\) return/);
 assert.match(s,/getPublishedBySeason\(seasonId\)/);
 assert.match(s,/getByMatchId\(String\(match.id\)\)/);
 assert.match(s,/attendanceAvailable \? teamAttendance\?\.get\(playerId\)\?\.p \?\? 0 : "—"/);
 assert.match(s,/expectedRoster: savedFinalStagePlayers/);
 assert.match(s,/replaceTeamPlayers/);
});
