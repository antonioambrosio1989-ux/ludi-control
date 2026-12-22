import test from "node:test";
import assert from "node:assert/strict";
import { canOpenQuickAssist, initialAssistValues, getAssistTeamTotal, canAdjustAssist, adjustAssist, getAssistFormEntries, assistFormDirty, ASSIST_REVIEW_LABELS } from "../src/services/match/QuickAssistForm.ts";
const match={id:"m",seasonId:"s",status:"played",homeTeamId:"h",awayTeamId:"a"};
const report={matchId:"m",seasonId:"s",status:"published",version:2,data:{matchId:"m",status:"finished"}};
const preview={ok:true,version:2,state:"pending",teams:[{teamId:"h",maxAssists:2},{teamId:"a",maxAssists:1}],rows:[
  {playerId:"h1",teamId:"h",goals:0,assists:1,linkedAssists:1,maxAssists:2},
  {playerId:"h2",teamId:"h",goals:1,assists:0,linkedAssists:0,maxAssists:1},
  {playerId:"a1",teamId:"a",goals:0,assists:0,linkedAssists:0,maxAssists:1}
]};
test("pulsante solo per tabellino pubblicato disputato nella stagione attiva",()=>{
  assert.equal(canOpenQuickAssist(match,report,"s"),true);
  assert.equal(canOpenQuickAssist(match,{...report,seasonId:undefined},"s"),true);
  for(const status of ["scheduled","walkover","postponed","finished","cancelled","live"])
    assert.equal(canOpenQuickAssist({...match,status},report,"s"),false);
  assert.equal(canOpenQuickAssist(match,report,undefined),false);
  assert.equal(canOpenQuickAssist(match,report,"other"),false);
  assert.equal(canOpenQuickAssist(match,{...report,seasonId:"other"},"s"),false);
  assert.equal(canOpenQuickAssist(match,{...report,status:"draft"},"s"),false);
  assert.equal(canOpenQuickAssist(match,{...report,version:0},"s"),false);
  assert.equal(canOpenQuickAssist(match,{...report,data:{...report.data,matchId:"other"}},"s"),false);
  assert.equal(canOpenQuickAssist(match,undefined,"s"),false);
});
test("nomi dei tre stati distinti",()=>assert.deepEqual(ASSIST_REVIEW_LABELS,{pending:"Da inserire",in_progress:"In lavorazione",completed:"Completati"}));
test("valori iniziali e contatori separati, nessuna modifica dell'input",()=>{
  const values=initialAssistValues(preview.rows);
  assert.equal(assistFormDirty(preview,values),false);
  assert.equal(getAssistTeamTotal(preview,values,"h"),1);
  assert.equal(getAssistTeamTotal(preview,values,"a"),0);
  const changed=adjustAssist(preview,values,"a1",1);
  assert.equal(getAssistTeamTotal(preview,changed,"a"),1);
  assert.equal(values.get("a1"),0);
  assert.equal(assistFormDirty(preview,changed),true);
});
test("limite squadra e individuale, nessun credito extra per il marcatore",()=>{
  const values=initialAssistValues(preview.rows);
  const changed=adjustAssist(preview,values,"h2",1);
  assert.equal(getAssistTeamTotal(preview,changed,"h"),2);
  assert.equal(canAdjustAssist(preview,changed,preview.rows[0],1),false);
  assert.equal(adjustAssist(preview,changed,"h2",1),changed);
  assert.equal(adjustAssist(preview,changed,"unknown",1),changed);
  assert.equal(canAdjustAssist(preview,changed,preview.rows[2],1),true);
});
test("non scende sotto assist collegati e zero",()=>{
  const values=initialAssistValues(preview.rows);
  assert.equal(adjustAssist(preview,values,"h1",-1),values);
  assert.equal(adjustAssist(preview,values,"h2",-1),values);
});
test("payload assoluto per tutti i giocatori con i soli campi consentiti",()=>{
  const values=adjustAssist(preview,initialAssistValues(preview.rows),"h2",1);
  assert.deepEqual(getAssistFormEntries(preview,values),[{playerId:"h1",assists:1},{playerId:"h2",assists:1},{playerId:"a1",assists:0}]);
});
test("contatori legacy incoerenti correggibili in diminuzione ma non salvabili finché invalidi",()=>{
  const values=new Map([["h1",3],["h2",1],["a1",0]]);
  assert.equal(getAssistFormEntries(preview,values),null);
  assert.equal(canAdjustAssist(preview,values,preview.rows[0],-1),true);
  const next=adjustAssist(preview,adjustAssist(preview,values,"h1",-1),"h1",-1);
  assert.ok(getAssistFormEntries(preview,next));
});
test("payload incompleto, alterato, negativo, frazionario o duplicato respinto",()=>{
  for(const value of [-1,0.5,NaN]) {
    const values=new Map(initialAssistValues(preview.rows)); values.set("a1",value);
    assert.equal(getAssistFormEntries(preview,values),null);
  }
  const values=new Map(initialAssistValues(preview.rows));values.delete("a1");values.set("other",0);
  assert.equal(getAssistFormEntries(preview,values),null);
  assert.equal(getAssistFormEntries({...preview,rows:[preview.rows[0],preview.rows[0],preview.rows[2]]},initialAssistValues(preview.rows)),null);
});
test("zero verificabile se nessun assist già collegato",()=>{
  const rows=preview.rows.map(row=>({...row,assists:0,linkedAssists:0}));
  const p={...preview,rows};
  assert.deepEqual(getAssistFormEntries(p,initialAssistValues(rows)),rows.map(row=>({playerId:row.playerId,assists:0})));
});
