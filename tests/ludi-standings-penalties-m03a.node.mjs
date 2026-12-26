import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveStandingsPenalties, validatePenaltyPolicy, assertAutomaticPenaltyRuleUnchanged, buildPenaltyLegend } from '../src/services/standings/StandingsPenalties.ts';
import { calculateStandings } from '../src/services/standings/StandingsCalculator.ts';
const teamIds = ['a','b','c','d','e','f'];
function game(id, away, day, status='played', home='a') {
  return {id,seasonId:'s',homeTeamId:home,awayTeamId:away,date:'2026-12-'+day,time:'20:30',status,published:true,matchweek:Number(day)};
}
function report(m, winner) {
  return {matchId:m.id,seasonId:'s',status:'published',data:{matchId:m.id,status:m.status,homeScore:winner===m.awayTeamId?0:6,
    awayScore:winner===m.awayTeamId?6:0,...(m.status==='walkover'?{walkoverWinnerTeamId:winner}:{})}};
}
const policy={version:1,manual:[],automatic:{lastMatches:3,pointsPerLoss:2}};
function run(matches,reports,extra={}){
  return deriveStandingsPenalties({seasonId:'s',teamIds,roundsPerPair:1,completeSnapshot:true,matches,reports,policy,...extra});
}
const a=game('ab','b','01'), b=game('ac','c','02'), w=game('ad','d','13','walkover'), e=game('ae','e','15','scheduled'), f=game('af','f','16','postponed');
test('quinta gara teorica: recupero pendente mantiene quattro residue; nessuna penalizzazione',()=>{
  const r=run([a,{...b,status:'postponed',date:'',time:''},w,e,f],[report(a),report(w,'d')]);
  assert.equal(r.ready,true);assert.equal(r.evaluations[0].remainingIncludingMatch,4);assert.equal(r.evaluations[0].points,0);
});
test('recupero giocato prima: tre gare residue, si applica; matchweek non decide',()=>{
  const r=run([a,{...b,matchweek:99},w,e,f],[report(a),report(b),report(w,'d')]);
  assert.equal(r.ready,true);assert.equal(r.evaluations[0].remainingIncludingMatch,3);assert.equal(r.deductions.get('a'),2);
});
test('recupero effettivamente disputato dopo il tavolino non cambia retroattivamente il conteggio',()=>{
  const late={...b,date:'2026-12-20'};
  const r=run([a,late,w,e,f],[report(a),report(late),report(w,'d')]);
  assert.equal(r.ready,true);assert.equal(r.evaluations[0].remainingIncludingMatch,4);
});
test('calendario non ancora generato non riduce il totale: andata e ritorno',()=>{
  const r=run([a,b,w],[report(a),report(b),report(w,'d')],{roundsPerPair:2});
  assert.equal(r.ready,true);assert.equal(r.evaluations[0].remainingIncludingMatch,8);assert.equal(r.deductions.has('a'),false);
});
test('due tavolini idempotenti, somma manuale e revoca automatica al ritorno a giocata',()=>{
  const w2={...e,status:'walkover'};
  const p={...policy,manual:[{teamId:'a',points:3}]};
  const ms=[a,b,w,w2,f],rs=[report(a),report(b),report(w,'d'),report(w2,'e')];
  const r=run(ms,rs,{policy:p});assert.equal(r.deductions.get('a'),7);
  assert.equal(run(ms,rs,{policy:p}).deductions.get('a'),7);
  const restored={...w,status:'played'};
  assert.equal(run([a,b,restored,w2,f],[report(a),report(b),report(restored),report(w2,'e')],{policy:p}).deductions.get('a'),5);
});
test('bye e spareggi non alterano conteggio; risultato sintetico da ritiro conta come concluso senza nuova sanzione',()=>{
  const m={...b,status:'finished',homeScore:6,awayScore:0};
  const r=run([a,m,w,e,f,game('bye','__ludi_bye__','03','cancelled'),{...game('playoff','d','05'),matchType:'titlePlayoff'}],
   [report(a),report(w,'d')],{maturedWithdrawalMatchIds:[m.id]});
  assert.equal(r.ready,true);assert.equal(r.evaluations.length,1);assert.equal(r.evaluations[0].remainingIncludingMatch,3);
});
test('ritiro void_all: solo il perimetro sportivo effettivo determina il totale',()=>{
  const r=run([a,w,e,f],[report(a),report(w,'d')],{teamIds:['a','b','d','e','f'],registeredTeamIds:teamIds});
  assert.equal(r.ready,true);assert.equal(r.evaluations[0].remainingIncludingMatch,3);
});
test('snapshot parziale, doppioni, data impossibile, report incoerente e annullamento non certificato bloccano',()=>{
  for(const [ms,rs,opts] of [
    [[a,b,w],[report(a),report(b),report(w,'d')],{completeSnapshot:false}],
    [[a,b,w,w],[report(a),report(b),report(w,'d')],{}],
    [[a,b,{...w,date:'2026-02-30'}],[report(a),report(b),report(w,'d')],{}],
    [[a,b,w],[report(a),report(b),report(w,'x')],{}],
    [[a,{...b,status:'cancelled'},w],[report(a),report(w,'d')],{}],
    [[a,b,w,{...a,id:'ab2',date:'2026-12-03'}],[report(a),report(b),report(w,'d')],{}]
  ]) {const r=run(ms,rs,opts);assert.equal(r.ready,false);assert.equal(r.deductions,undefined);}
});
test('regola zero disattivata, validazione interi, immutabile dopo la conferma',()=>{
  const off={version:1,manual:[],automatic:{lastMatches:0,pointsPerLoss:0}};
  assert.equal(run([],[],{policy:off,completeSnapshot:false}).ready,true);
  assert.throws(()=>assertAutomaticPenaltyRuleUnchanged(off,policy));
  assert.throws(()=>assertAutomaticPenaltyRuleUnchanged(policy,{version:1,manual:[]}));
  assert.doesNotThrow(()=>assertAutomaticPenaltyRuleUnchanged(policy,{...policy,manual:[{teamId:'a',points:3}]}));
  for(const p of [{...policy,automatic:{lastMatches:6,pointsPerLoss:1}},{...policy,manual:[{teamId:'a',points:-1}]},{...policy,manual:[{teamId:'a',points:1.5}]}])assert.throws(()=>validatePenaltyPolicy(p,teamIds));
});
test('calculator vero: penalità prima dei tie-break, valori negativi, statistiche identiche, legacy intatto',()=>{
  const ms=[a,b,w],rs=[report(a),report(b),report(w,'d')];
  const before=calculateStandings(ms,rs,{teamIds});
  const after=calculateStandings(ms,rs,{teamIds,penaltyDeductions:new Map([['a',7]])});
  const x=before.find(r=>r.teamId==='a'), y=after.find(r=>r.teamId==='a');
  assert.equal(x.points,6); assert.equal(y.points,-1);assert.equal(y.penaltyPoints,7);
  assert.deepEqual({...y,points:x.points,penaltyPoints:undefined},{...x,penaltyPoints:undefined});
  assert.notEqual(before[0].teamId,after[0].teamId);
  assert.deepEqual(calculateStandings(ms,rs,{teamIds}),before);
});
test('legenda: importi uguali stesso asterisco e valori diversi in ordine crescente',()=>{
 const r=buildPenaltyLegend([{teamId:'a',penaltyPoints:6},{teamId:'b',penaltyPoints:2},{teamId:'c',penaltyPoints:2},{teamId:'d',penaltyPoints:3},{teamId:'e'}]);
 assert.deepEqual(r.legend,[{points:2,marker:'*'},{points:3,marker:'**'},{points:6,marker:'***'}]);
 assert.equal(r.byTeam.get('c'),'*');assert.equal(r.byTeam.get('e'),undefined);
});
