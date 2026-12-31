import test from 'node:test';
import assert from 'node:assert/strict';
import {resolvePublishedReviewPlayers as resolve} from '../src/services/match/PublishedReviewPlayers.ts';
const id='C0ZmqoJaSzz6LyamI7ME', team='bolton-wanderers';
function fixture(){
 const d={matchId:'rFlP7ErBt2ZnmGDYVBce',homePresentPlayerIds:[],awayPresentPlayerIds:[id],performances:{[id]:{playerId:id,teamId:team,vote:6,goals:1,assists:0}}};
 return {match:{id:d.matchId,status:'played',homeTeamId:'norwich-city',awayTeamId:team},current:structuredClone(d),baseline:structuredClone(d),competitionId:'championship',profiles:[{id,competitionId:'championship',firstName:'Andrea',lastName:'Pagano'}],knownIds:[],teamNames:{home:'Norwich',away:'Bolton'}};
}
test('real historical participant, no invented role',()=>{assert.deepEqual(resolve(fixture()),[{id,name:'Andrea Pagano',teamId:team,teamName:'Bolton'}]);});
test('new player or no cloud baseline cannot be accepted',()=>{const f=fixture();f.baseline.awayPresentPlayerIds=[];assert.deepEqual(resolve(f),[]);f.baseline=undefined;assert.deepEqual(resolve(f),[]);});
test('wrong competition, wrong team, duplicate and existing player excluded',()=>{for(const modify of [f=>f.profiles[0].competitionId='league-one',f=>f.current.performances[id].teamId='norwich-city',f=>f.current.awayPresentPlayerIds.push(id),f=>f.knownIds.push(id)]){const f=fixture();modify(f);assert.deepEqual(resolve(f),[]);}});
test('missing profile stays unresolved',()=>{const f=fixture();f.profiles=[];assert.deepEqual(resolve(f),[]);});
test('known historical goalkeeper based on goals conceded',()=>{const f=fixture();f.baseline.performances[id].goalsConceded=2;assert.equal(resolve(f)[0].role,'Portiere');});
