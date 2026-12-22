import test from "node:test";
import assert from "node:assert/strict";
import { inspectQuickAssistReport, planQuickAssistReview, getAssistReviewState } from "../src/services/match/QuickAssistReview.ts";
const match = { id:"m1", seasonId:"s1", status:"played", homeTeamId:"home", awayTeamId:"away" };
const perf = (id, teamId, goals, assists=0, status="rated") => ({playerId:id, teamId, goals, assists, status, vote:7, yellowCards:1, redCards:0});
const goal = (id, scorerPlayerId, teamId, type="action", assistPlayerId) => ({id, scorerPlayerId, teamId, minute:1, type, ...(assistPlayerId ? {assistPlayerId} : {})});
function fixture() {
  return {matchId:"m1", seasonId:"s1", status:"published", version:4, publishedAt:"original", data:{
    matchId:"m1", status:"finished", homeScore:3, awayScore:1,
    homePresentPlayerIds:["h1","h2","h3"], awayPresentPlayerIds:["a1","a2"],
    performances:{h1:perf("h1","home",2),h2:perf("h2","home",0),h3:perf("h3","home",0,0,"sv"),a1:perf("a1","away",1),a2:perf("a2","away",0)},
    goals:[goal("1","h1","home"),goal("2","h1","home"),goal("3","a2","home","ownGoal"),goal("4","a1","away")],
    mvpPlayerId:"h1",mvpPhotoUrl:"https://example.test/mvp"
  }};
}
function req(r, values={}, state="completed") {
  return {expectedVersion:r.version,state,entries:Object.keys(r.data.performances).map(playerId=>({playerId,assists:values[playerId]??0}))};
}
const rejects=(f,code)=>assert.throws(f,{code});
test("solo presenti, due squadre, SV ammesso, autorete non assistibile",()=>{
  const p=inspectQuickAssistReport(match,fixture());
  assert.equal(p.rows.length,5);
  assert.deepEqual(p.teams,[{teamId:"home",maxAssists:2},{teamId:"away",maxAssists:1}]);
  assert.equal(p.rows.find(r=>r.playerId==="h1").maxAssists,0);
});
test("inserimento atomico pianificato: solo assists cambia, input intatto",()=>{
  const r=fixture(), before=structuredClone(r);
  const out=planQuickAssistReview(match,r,req(r,{h2:1,h3:1,a2:1}));
  assert.equal(out.version,5); assert.equal(out.changedPlayers,3);
  assert.equal(out.assistReview.state,"completed");
  const back=structuredClone(out.data);
  for(const p of Object.values(back.performances)) p.assists=0;
  assert.deepEqual(back,before.data); assert.deepEqual(r,before);
  assert.equal(out.data.goals,r.data.goals);
});
test("zero verificato è completato, senza modifica ai dati",()=>{
  const r=fixture(), out=planQuickAssistReview(match,r,req(r));
  assert.equal(out.changedPlayers,0); assert.equal(out.data,r.data);
  assert.equal(out.version,5); assert.equal(getAssistReviewState({...r,...out}),"completed");
});
test("salvataggio parziale e correzione successiva senza sommare due volte",()=>{
  let r=fixture();
  r={...r,...planQuickAssistReview(match,r,req(r,{h2:1},"in_progress"))};
  assert.equal(getAssistReviewState(r),"in_progress");
  r={...r,...planQuickAssistReview(match,r,req(r,{h2:2}))};
  assert.equal(r.data.performances.h2.assists,2); assert.equal(getAssistReviewState(r),"completed");
  assert.equal(planQuickAssistReview(match,r,req(r,{h2:2})).noChange,true);
});
test("vecchi assist non equivalgono a revisione conclusa; nuova versione invalida marker",()=>{
  const r=fixture(); r.data.performances.h2.assists=1;
  assert.equal(getAssistReviewState(r),"in_progress");
  r.assistReview={state:"completed",reportVersion:3};
  assert.equal(getAssistReviewState(r),"in_progress");
});
test("versione obsoleta rifiutata",()=>{
  const r=fixture(); rejects(()=>planQuickAssistReview(match,r,{...req(r),expectedVersion:3}),"STALE_VERSION");
});
test("matchweek non rilevante; stagione e identità devono coincidere",()=>{
  rejects(()=>inspectQuickAssistReport({...match,seasonId:"s2"},fixture()),"STALE_MATCH");
  rejects(()=>inspectQuickAssistReport({...match,id:"m2"},fixture()),"STALE_MATCH");
});
test("bozza, live, rinviata, annullata e tavolino esclusi",()=>{
  for(const status of ["scheduled","live","postponed","cancelled","walkover"]) rejects(()=>inspectQuickAssistReport({...match,status},fixture()),"REPORT_NOT_ELIGIBLE");
  rejects(()=>inspectQuickAssistReport(match,{...fixture(),status:"draft"}),"REPORT_NOT_ELIGIBLE");
});
test("limite complessivo per squadra al netto delle autoreti",()=>{
  const r=fixture(); rejects(()=>planQuickAssistReview(match,r,req(r,{h2:2,h3:1})),"TEAM_ASSIST_LIMIT");
});
test("non si può assistere a un proprio gol",()=>{
  const r=fixture(); rejects(()=>planQuickAssistReview(match,r,req(r,{h1:1})),"PLAYER_ASSIST_LIMIT");
});
test("giocatore con assist legato a rete preesistente non può perderlo nella scorciatoia",()=>{
  const r=fixture(); r.data.goals[0].assistPlayerId="h2";
  rejects(()=>planQuickAssistReview(match,r,req(r)),"LINKED_ASSIST_CONFLICT");
  assert.equal(planQuickAssistReview(match,r,req(r,{h2:1})).data.goals[0].assistPlayerId,"h2");
});
test("legami espliciti incoerenti bloccati",()=>{
  for(const [index,assister] of [[0,"h1"],[0,"a1"],[2,"h2"]]){
    const r=fixture();r.data.goals[index].assistPlayerId=assister;
    rejects(()=>inspectQuickAssistReport(match,r),"INVALID_LINKED_ASSIST");
  }
});
test("valori negativi, frazionari, stringhe, non numerici e sconosciuti rifiutati",()=>{
  for(const n of [-1,0.5,"1",NaN,Infinity]){
    const r=fixture(); rejects(()=>planQuickAssistReview(match,r,req(r,{h2:n})),"INVALID_ASSIST_ENTRIES");
  }
  const r=fixture(), q=req(r);q.entries[0].playerId="unknown";
  rejects(()=>planQuickAssistReview(match,r,q),"INVALID_ASSIST_ENTRIES");
});
test("lista incompleta o duplicata rifiutata",()=>{
  const r=fixture(), q=req(r);q.entries.pop();
  rejects(()=>planQuickAssistReview(match,r,q),"INVALID_ASSIST_ENTRIES");
  q.entries.push(q.entries[0]);rejects(()=>planQuickAssistReview(match,r,q),"INVALID_ASSIST_ENTRIES");
});
test("presenze, risultato, reti e marcatori incoerenti bloccati",()=>{
  let r=fixture();r.data.awayPresentPlayerIds.push("h1");
  rejects(()=>inspectQuickAssistReport(match,r),"DUPLICATE_PLAYER");
  r=fixture();r.data.homeScore=4;rejects(()=>inspectQuickAssistReport(match,r),"INVALID_SCORE");
  r=fixture();r.data.performances.h1.goals=1;rejects(()=>inspectQuickAssistReport(match,r),"INVALID_GOALS");
  r=fixture();r.data.goals[1].id="1";rejects(()=>inspectQuickAssistReport(match,r),"DUPLICATE_GOAL");
});
