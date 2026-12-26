import test from "node:test";
import assert from "node:assert/strict";
import {registerHooks} from "node:module";
import {readFileSync,existsSync} from "node:fs";
registerHooks({resolve(s,c,n){if(s.startsWith(".")&&!s.endsWith(".ts")&&/IndividualQuizReferenceGuard\.ts$/.test(c.parentURL??""))return n(s+".ts",c);return n(s,c);}});
const {quizReferencePaths:paths,assertQuizReferencesCurrent:guard}=await import("../src/server/games/quiz/IndividualQuizReferenceGuard.ts");
const {individualSeasonTombstonePath:marker}=await import("../src/services/player/IndividualDeletionTombstone.ts");
const q=(playerIds=[],seasonIds=[])=>({sourceSnapshot:{playerIds,seasonIds}});
const seven=(...qs)=>[...qs,...Array.from({length:7-qs.length},()=>q())];
const db={doc:path=>({path})};
const tx=(markers=[])=>({getAll:async(...refs)=>refs.map(ref=>({ref,exists:markers.includes(ref.path)}))});
test("B2: only source season; B1/B3 and merge tombstones always block",async()=>{
 await assert.rejects(guard(db,tx([marker("current","p")]),seven(q(["p"],["current"]))),/QUIZ_PLAYER_ARCHIVED/);
 await guard(db,tx([marker("current","p")]),seven(q(["p"],["past"])));
 await assert.rejects(guard(db,tx(["playerMergeTombstones/p"]),seven(q(["p"],["past"]))),/QUIZ_PLAYER_ARCHIVED/);
});
test("multi-season checks within a question, not across unrelated questions",async()=>{
 await guard(db,tx([marker("current","p")]),seven(q(["p"],["past"]),q(["q"],["current"])));
 await assert.rejects(guard(db,tx([marker("current","p")]),seven(q(["p"],["past","current"]))),/QUIZ_PLAYER_ARCHIVED/);
 assert.equal(paths(seven(q(["p","p"],["past","past"]))).length,2);
});
test("missing and malformed source, incomplete reads, read errors and excessive scope fail closed",async()=>{
 for(const bad of [{},{sourceSnapshot:{}},q(["p"],[]),q(["p/x"],["past"])]) assert.throws(()=>paths(seven(bad)),/QUIZ_SOURCE_INVALID/);
 assert.throws(()=>paths(seven(q(Array.from({length:100},(_,i)=>"p"+i),Array.from({length:51},(_,i)=>"s"+i)))),/QUIZ_SOURCE_LIMIT/);
 await assert.rejects(guard(db,{getAll:async()=>[]},seven(q(["p"],["past"]))),/QUIZ_GUARD_READ/);
 await assert.rejects(guard(db,{getAll:async()=>{throw Error("READ_FAILED")}},seven(q(["p"],["past"]))),/READ_FAILED/);
 await guard(db,{getAll:async()=>{throw Error("unexpected read")}},seven());
});
test("authoritative save and both draft publication paths are guarded before writes",()=>{
 const service=readFileSync(new URL("../src/server/games/quiz/WeeklyQuizAdminGenerationService.ts",import.meta.url),"utf8");
 assert.ok(service.indexOf("await assertQuizReferencesCurrent(adminDb, transaction, generated.questions)")<service.indexOf("transaction.delete(doc.ref)"));
 assert.ok(service.includes("await assertQuizReferencesCurrent(adminDb, transaction, questions.docs.map(doc => doc.data()))"));
 const route=new URL("../app/api/admin/games/quiz/weekly/route.ts",import.meta.url);
 if(existsSync(route)){
  const s=readFileSync(route,"utf8");
  assert.ok(s.includes("await assertQuizReferencesCurrent(adminDb, transaction, currentQuestions.docs.map(doc => doc.data()))"));
  assert.ok(s.indexOf("await assertQuizReferencesCurrent(adminDb, transaction, currentQuestions.docs.map(doc => doc.data()))")<s.indexOf("transaction.update(reference"));
 }
});
