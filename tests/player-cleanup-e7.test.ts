import { test } from "vitest";
import assert from "node:assert/strict";
import { planPlayerCleanupBatch } from "../src/services/player/PlayerCleanupBatchPlan";
import { parseTemporaryLineupGuestId } from "../src/services/match/TemporaryMatchPlayer";
import { fixture, competition } from "./player-cleanup-e7-fixture";

test("due giocatori nello stesso report: un solo backup per documento, conversione di entrambi",()=>{
  const x=fixture("pure"),snapshot=structuredClone(x.rows);
  const p=planPlayerCleanupBatch(x.rows,competition,[x.b,x.a]);
  assert.deepEqual(x.rows,snapshot);
  assert.equal(p.changes.length,10);
  assert.equal(p.temporaryIds.length,2);
  assert.equal(p.deletionAuthorized,false);
  assert.deepEqual(p,planPlayerCleanupBatch(x.rows,competition,[x.a,x.b]));
  const c=p.changes.find(r=>r.path===x.reportPath)!;
  const v=p.changes.find(r=>r.path===x.reportPath+"/versions/1")!;
  assert.deepEqual(v.after!.data,c.after!.data);
  const [a,b]=p.temporaryIds;
  assert.equal(parseTemporaryLineupGuestId(a)?.name,"Mario Rossi");
  assert.equal(parseTemporaryLineupGuestId(b)?.name,"Luca Verdi");
  assert.deepEqual(JSON.parse(JSON.stringify(c.after).replaceAll(a,x.a).replaceAll(b,x.b)),c.before);
  assert.equal(new Set(p.changes.map(c=>c.path)).size,p.changes.length);
});
test("selezione intera respinta se uno dei due non è eliminabile",()=>{
  const x=fixture("protected");
  x.rows.push({path:"hallOfFame/e7-award",data:{playerId:x.b}});
  assert.throws(()=>planPlayerCleanupBatch(x.rows,competition,[x.a,x.b]),/E4_NOT_ELIGIBLE/);
  assert.throws(()=>planPlayerCleanupBatch(x.rows,competition,[x.b,x.a]),/E4_NOT_ELIGIBLE/);
});
test("riferimento tra due profili selezionati non viene nascosto",()=>{
  const x=fixture("cross");
  x.rows.find(r=>r.path==="players/"+x.a)!.data.externalReference=x.b;
  assert.throws(()=>planPlayerCleanupBatch(x.rows,competition,[x.a,x.b]),/E4_UNSUPPORTED_REFERENCE/);
});
test("selezione vuota, doppia, malformata o superiore al limite",()=>{
  const x=fixture("invalid");
  for(const ids of [[],[x.a,x.a],["wrong/path"],["1","2","3","4","5","6"]])assert.throws(()=>planPlayerCleanupBatch(x.rows,competition,ids),/E7_INVALID_SELECTION/);
});
test("collisione aggregata oltre 45 documenti respinta",()=>{
  const x=fixture("budget");
  const rows=[...x.rows],ids=[x.a,x.b];
  for(let i=0;i<3;i++){const y=fixture("extra"+i);rows.push(...y.rows);ids.push(y.a);}
  // Add five distinct report versions to each of five selected profiles.
  for(const id of ids){
    const row=rows.find(r=>r.path.startsWith("matchReports/")&&r.path.endsWith("/versions/1")&&JSON.stringify(r.data).includes(id))!;
    for(let n=2;n<=6;n++){
      const path=row.path.replace(/\/1$/,"/"+(n+ids.indexOf(id)*10));
      rows.push({path,data:{...row.data,version:n}});
    }
  }
  // 5 profiles * 4 removals + 4 reports/version groups + 25 extra versions = >45.
  assert.throws(()=>planPlayerCleanupBatch(rows,competition,ids),/E7_CHANGE_LIMIT/);
});
