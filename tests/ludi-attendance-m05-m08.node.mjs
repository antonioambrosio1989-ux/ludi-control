import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
registerHooks({resolve(s,c,n){if(s==='./TemporaryMatchPlayer'&&c.parentURL?.endsWith('/MatchAttendanceRoster.ts'))return n(s+'.ts',c);return n(s,c);}});
const {classifyAttendanceRoster:classify,createManualTemporaryPlayer:create,filteredPrefill:prefill,replaceTemporaryAttendance:replace,deduplicateAttendanceEntries:dedup}=await import('../src/services/match/MatchAttendanceRoster.ts');
const {parseTemporaryLineupGuestId,createTemporaryLineupGuestId,createTemporaryGoalkeeperId}=await import('../src/services/match/TemporaryMatchPlayer.ts');
const r=(playerId,status='active',teamId='t',seasonId='s')=>({playerId,status,teamId,seasonId,role:'Attaccante'});
const p=(id,competitionId='c')=>({id,competitionId,firstName:'Mario',lastName:id});
const rows=[r('valid'),r('inactive','inactive'),r('transferred','transferred'),r('withdrawn','withdrawn'),r('ghost'),r('empty'),r('foreign'),r('other','active','other'),r('old','active','t','old')];
const profiles=[...['valid','inactive','transferred','withdrawn','other','old'].map(id=>p(id)),{...p('empty'),lastName:''},p('foreign','different')];
const temp=create('t','m','Mario','Rossi','Attaccante','uuid1');
const archived=createTemporaryLineupGuestId({teamId:'t',guestId:'archived-'+'a'.repeat(64),name:'Mario Rossi',role:'Attaccante'});
test('solo iscrizioni attive, profilo valido, squadra stagione competizione',()=>{
 assert.deepEqual(classify(rows,profiles,[],'s','t','c').current.map(p=>p.id),['valid']);
});
test('presenze storiche e riferimenti ignoti non entrano in rosa e non spariscono',()=>{
 const result=classify(rows,profiles,['inactive','transferred','withdrawn','ghost',temp,archived],'s','t','c');
 assert.deepEqual(result.historical.map(p=>p.id),['inactive','transferred','withdrawn']);
 assert.deepEqual(result.unresolved,['ghost']); assert.equal(result.temporary.length,2);
});
test('identita provvisoria solo per gara, ruoli e nome completo',()=>{
 assert.notEqual(temp,create('t','m2','Mario','Rossi','Attaccante','uuid1'));
 assert.notEqual(temp,create('t','m','Mario','Rossi','Attaccante','uuid2'));
 assert.equal(parseTemporaryLineupGuestId(temp).name,'Mario Rossi');
 assert.equal(parseTemporaryLineupGuestId(create('t','m','Mario','Rossi','Difensore','uuid')).role,'Difensore');
 assert.throws(()=>create('t','m','','Rossi','Attaccante','uuid'));
 assert.throws(()=>create('t','m','Mario','Rossi','Portiere','uuid'));
});
test('prefill non riesuma svincolati, profili assenti, guest di altra squadra o archiviati',()=>{
 const other=create('other','m','Mario','Rossi','Attaccante','uuid');
 assert.deepEqual(prefill(['valid','inactive','transferred','ghost','foreign','valid',temp,archived,other],rows,profiles,'s','t','c'),['valid',temp]);
});
test('dedup preferisce iscrizione attiva senza mescolare squadre',()=>{
 assert.deepEqual(dedup([r('valid','inactive'),r('valid'),r('valid','active','other')]).map(x=>[x.status,x.teamId]),[['active','t'],['active','other']]);
});
const target={id:'valid',name:'Mario Rossi',role:'Attaccante'};
const data={matchId:'m',status:'played',homeScore:2,awayScore:1,homePresentPlayerIds:[temp],awayPresentPlayerIds:['other'],performances:{[temp]:{playerId:temp,teamId:'t',status:'rated',vote:7,goals:1,assists:1,yellowCards:1,redCards:0}},goals:[{id:'g',teamId:'t',scorerPlayerId:temp,minute:2,type:'action'},{id:'a',teamId:'t',scorerPlayerId:'someone',assistPlayerId:temp,minute:3,type:'action'}],mvpPlayerId:temp,mvpPhotoUrl:'photo'};
test('sostituzione isolata preserva risultato voto cartellini gol assist MVP e originali',()=>{
 const before=structuredClone(data);const after=replace(data,'home','t',temp,target);
 assert.deepEqual(data,before); assert.equal(after.performances.valid.vote,7);assert.equal(after.performances.valid.yellowCards,1);assert.equal(after.goals[0].scorerPlayerId,'valid');assert.equal(after.goals[1].assistPlayerId,'valid');assert.equal(after.mvpPlayerId,'valid');assert.equal(after.mvpPhotoUrl,'photo');assert.equal(after.homeScore,2);assert.deepEqual(after.homePresentPlayerIds,['valid']);
});
test('collisioni, squadra, ruolo, riferimenti sconosciuti e archivio bloccati',()=>{
 assert.throws(()=>replace({...data,awayPresentPlayerIds:['valid']},'home','t',temp,target));
 assert.throws(()=>replace(data,'home','other',temp,target));
 assert.throws(()=>replace(data,'home','t',temp,{...target,role:'Difensore'}));
 assert.throws(()=>replace({...data,unknown:temp},'home','t',temp,target));
 assert.throws(()=>replace({...data,homePresentPlayerIds:[archived]},'home','t',archived,target));
});
test('portiere provvisorio legacy resta leggibile',()=>{
 const gk=createTemporaryGoalkeeperId({teamId:'t',firstName:'Mario',lastName:'Rossi'});
 assert.equal(classify(rows,profiles,[gk],'s','t','c').temporary[0].role,'Portiere');
});
