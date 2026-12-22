import test from "node:test";
import assert from "node:assert/strict";
import { selectSessionItems, startAssistSession, currentSessionItem, finishSessionItem, summarizeSession, sessionItemKey } from "../src/services/match/QuickAssistSession.ts";
const item = (id,state="pending",phase="regular",seasonId="s") => ({target:{phase,matchId:id,seasonId},teamNames:{h:"H",a:"A"},label:id,state});
test("default solo incompleti, ordine della vista conservato",()=>{
  const items=[item("c","completed"),item("b","in_progress"),item("a")];
  assert.deepEqual(selectSessionItems(items).map(i=>i.label),["b","a"]);
  assert.deepEqual(selectSessionItems(items,true).map(i=>i.label),["c","b","a"]);
});
test("deduplica esatta, fasi e stagioni distinte",()=>{
  const items=[item("a"),item("a"),item("a","pending","final"),item("a","pending","regular","t")];
  assert.equal(selectSessionItems(items).length,3);
  assert.notEqual(sessionItemKey(items[0].target),sessionItemKey(items[2].target));
});
test("sessione congelata rispetto ai dati in aggiornamento",()=>{
  const a=item("a"), b=item("b");
  const source=[a,b];const s=startAssistSession(source);
  a.target.matchId="changed"; a.teamNames.h="changed"; source.pop();
  assert.equal(s.queue.length,2);
  assert.equal(currentSessionItem(s).target.matchId,"a");
  assert.equal(currentSessionItem(s).teamNames.h,"H");
});
test("esiti distinti e avanzamento una gara alla volta",()=>{
  const a=item("a"),b=item("b"),c=item("c"),d=item("d");
  let s=startAssistSession([a,b,c,d]);
  const first=s;
  s=finishSessionItem(s,a.target,"completed");
  assert.equal(first.results.length,0);
  assert.equal(currentSessionItem(s).label,"b");
  s=finishSessionItem(s,b.target,"in_progress");
  s=finishSessionItem(s,c.target,"skipped");
  assert.equal(currentSessionItem(s).label,"d");
  assert.deepEqual(summarizeSession(s),{completed:1,partial:1,skipped:1,remaining:1});
  s=finishSessionItem(s,d.target,"completed");
  assert.equal(currentSessionItem(s),undefined);
  assert.deepEqual(summarizeSession(s),{completed:2,partial:1,skipped:1,remaining:0});
});
test("callback duplicati o fuori ordine non avanzano",()=>{
  const a=item("a"),b=item("b"); let s=startAssistSession([a,b]);
  assert.equal(finishSessionItem(s,b.target,"completed"),s);
  s=finishSessionItem(s,a.target,"completed");
  assert.equal(finishSessionItem(s,a.target,"completed"),s);
  assert.equal(finishSessionItem(s,{...b.target,seasonId:"different"},"completed"),s);
  s=finishSessionItem(s,b.target,"skipped");
  assert.equal(finishSessionItem(s,b.target,"completed"),s);
});
test("sessione vuota non genera una partita",()=>{
  const s=startAssistSession([]);
  assert.equal(currentSessionItem(s),undefined);
  assert.deepEqual(summarizeSession(s),{completed:0,partial:0,skipped:0,remaining:0});
});
test("selezione esplicita di gare completate non viene persa",()=>{
  const s=startAssistSession([item("a","completed")]);
  assert.equal(currentSessionItem(s).state,"completed");
});
