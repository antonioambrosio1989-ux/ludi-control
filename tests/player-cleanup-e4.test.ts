import { test } from "vitest";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { planPlayerCleanupArchive, type CleanupDocument } from "../src/services/player/PlayerCleanupArchivePlan";
import { parseTemporaryLineupGuestId } from "../src/services/match/TemporaryMatchPlayer";
const player="cleanup-e4-fixture-player", competition="league-one", sid="season-test";
const key="sp_"+Buffer.from(JSON.stringify([sid,player])).toString("base64url");
function fixture():CleanupDocument[]{
  const report={matchId:"fixture-match",status:"played",homeScore:2,awayScore:1,
    homePresentPlayerIds:[player,"other-player"],awayPresentPlayerIds:["other-away"],
    performances:{[player]:{playerId:player,teamId:"home",status:"rated",vote:7.5,goals:1,assists:1,yellowCards:0,redCards:0}, "other-player":{playerId:"other-player",teamId:"home",status:"rated"}},
    goals:[{id:"g1",scorerPlayerId:player,teamId:"home",type:"action",minute:4},{id:"g2",scorerPlayerId:"other-player",assistPlayerId:player,teamId:"home",type:"action",minute:8}],mvpPlayerId:"other-player"};
  return [
    {path:"players/"+player,data:{firstName:"Mario",lastName:"De Rossi",competitionId:competition}},
    {path:"playerPrivateProfiles/"+player,data:{birthYear:1992}},
    {path:"seasons/"+sid,data:{status:"active",competitionId:competition,name:"2026/27"}},
    {path:"seasonPlayers/roster-fixture-member",data:{playerId:player,seasonId:sid,teamId:"home",role:"Attaccante",status:"inactive"}},
    {path:"seasonPlayerKeys/"+key,data:{seasonId:sid,playerId:player,seasonPlayerId:"roster-fixture-member"}},
    {path:"matches/fixture-match",data:{seasonId:sid,status:"played",homeTeamId:"home",awayTeamId:"away"}},
    {path:"matchReports/fixture-match",data:{matchId:"fixture-match",seasonId:sid,status:"published",version:1,data:report}},
    {path:"matchReports/fixture-match/versions/1",data:{matchId:"fixture-match",seasonId:sid,version:1,data:structuredClone(report)}},
  ];
}
const plan=(rows:CleanupDocument[])=>planPlayerCleanupArchive(rows,competition,player);
const report=(rows:CleanupDocument[])=>rows.find(r=>r.path==="matchReports/fixture-match")!.data.data as Record<string,unknown>;
test("converte presenza, pagella, gol e assist senza alterare risultato, nomi o versione",()=>{
  const rows=fixture(),p=plan(rows),tmp=p.temporaryIds[0],g=parseTemporaryLineupGuestId(tmp);
  assert.equal(g?.name,"Mario De Rossi");assert.equal(g?.role,"Attaccante");assert.equal(p.appearances,1);
  const c=p.changes.find(c=>c.path==="matchReports/fixture-match")!;
  const before=report(rows),after=c.after!.data as typeof before;
  assert.equal(after.homeScore,before.homeScore);assert.equal(after.awayScore,before.awayScore);assert.equal(c.after!.version,1);
  assert.deepEqual(after.homePresentPlayerIds,[tmp,"other-player"]);
  const performances=after.performances as Record<string,Record<string,unknown>>;
  assert.equal(performances[tmp].playerId,tmp);assert.equal(performances[tmp].vote,7.5);assert.equal(performances[player],undefined);
  assert.equal((after.goals as Record<string,unknown>[])[0].scorerPlayerId,tmp);assert.equal((after.goals as Record<string,unknown>[])[1].assistPlayerId,tmp);
  assert.equal(after.mvpPlayerId,"other-player");assert.equal(p.deletionAuthorized,false);
  assert.deepEqual(report(rows).homePresentPlayerIds,[player,"other-player"]);
});
test("stesso ID temporaneo nelle versioni; diverso tra partite",()=>{
  const rows=fixture(),p=plan(rows);
  const a=p.changes.find(c=>c.path==="matchReports/fixture-match")!,b=p.changes.find(c=>c.path.endsWith("/versions/1"))!;
  assert.deepEqual(a.after!.data,b.after!.data);
  const another=structuredClone(rows[5]);another.path="matches/second";
  const second=structuredClone(rows[6]);second.path="matchReports/second";second.data.matchId="second";(second.data.data as Record<string,unknown>).matchId="second";
  rows.push(another,second);assert.equal(new Set(plan(rows).temporaryIds).size,2);
});
test("rimuove solo profili, iscrizione inattiva e registro esatto; piano non muta input",()=>{const rows=fixture(),snapshot=structuredClone(rows),p=plan(rows);assert.deepEqual(rows,snapshot);assert.deepEqual(p.changes.filter(x=>x.after===null).map(x=>x.path).sort(),["players/"+player,"playerPrivateProfiles/"+player,"seasonPlayers/roster-fixture-member","seasonPlayerKeys/"+key].sort());});
test("gestisce profilo libero a zero presenze",()=>{const rows=fixture().slice(0,2);assert.equal(plan(rows).convertedReports,0);assert.equal(plan(rows).changes.length,2);});
test("blocca nuovi MVP, premi, rose attive e import storici",()=>{
  for(const block of ["mvp","award","active","history"]){
    const rows=fixture();
    if(block==="mvp")report(rows).mvpPlayerId=player;
    if(block==="award")rows.push({path:"hallOfFame/a",data:{playerId:player}});
    if(block==="active")rows[3].data.status="active";
    if(block==="history")rows.push({path:"historicalPlayerSeasonStats/a",data:{playerId:player,seasonId:sid,competitionId:competition,appearances:1,goals:0}});
    assert.throws(()=>plan(rows),/E4_NOT_ELIGIBLE/);
  }
});
test("blocca disciplina invece di far sparire sanzioni",()=>{const rows=fixture();(report(rows).performances as Record<string,Record<string,unknown>>)[player].yellowCards=1;assert.throws(()=>plan(rows),/E4_DISCIPLINE_UNVERIFIED/);});
test("blocca riferimenti sconosciuti e registri disciplina",()=>{for(const path of ["unknown/nested/refs/doc","disciplinaryRecords/r","lineupAdminEdits/r"]){const rows=fixture();rows.push({path,data:{id:player}});assert.throws(()=>plan(rows),/E4_UNSUPPORTED_REFERENCE/);}});
test("blocca campo tabellino non gestito",()=>{const rows=fixture();report(rows).extra={playerId:player};assert.throws(()=>plan(rows),/E4_REPORT_UNKNOWN_REFERENCE/);});
test("blocca ruolo non dimostrato",()=>{const rows=fixture().filter(r=>!r.path.startsWith("seasonPlayer"));assert.throws(()=>plan(rows),/E4_ROLE_UNVERIFIED/);});
test("blocca registro incoerente e riferimenti a ID iscrizione",()=>{const rows=fixture();rows[4].data.seasonPlayerId="wrong";assert.throws(()=>plan(rows),/E4_REGISTRY_CONFLICT/);const other=fixture();other.push({path:"unknown/data",data:{membership:"roster-fixture-member"}});assert.throws(()=>plan(other),/E4_UNSUPPORTED_REFERENCE/);});
test("rimuove chiave identità solo se hash e dati coincidono",()=>{const rows=fixture();const hash=createHash("sha256").update(JSON.stringify([competition,"mario","de rossi",1992])).digest("hex");rows.push({path:"playerIdentityKeys/"+hash,data:{playerId:player,competitionId:competition,firstName:"Mario",lastName:"De Rossi",birthYear:1992}});assert.ok(plan(rows).changes.some(x=>x.path==="playerIdentityKeys/"+hash&&x.after===null));rows[rows.length-1].data.birthYear=1991;assert.throws(()=>plan(rows),/E4_IDENTITY_KEY_CONFLICT/);});
test("blocca oltre 5 presenze rilette",()=>{const rows=fixture();for(let i=0;i<5;i++){const a=structuredClone(rows[5]),b=structuredClone(rows[6]);a.path="matches/m"+i;b.path="matchReports/m"+i;b.data.matchId="m"+i;(b.data.data as Record<string,unknown>).matchId="m"+i;rows.push(a,b);}assert.throws(()=>plan(rows),/E4_NOT_ELIGIBLE/);});
test("preserva fasi finali con identità distinta",()=>{const rows=fixture();rows[5].path="finalStageMatches/fixture-match";rows[6].path="finalStageMatchReports/fixture-match";rows[7].path="finalStageMatchReports/fixture-match/versions/1";assert.equal(plan(rows).convertedReports,1);});

function missingAttendanceFixture(){
 const rows=fixture();
 for(const r of rows.filter(r=>r.path.startsWith("matchReports/"))){
  const d=r.data.data as Record<string,unknown>,p=(d.performances as Record<string,Record<string,unknown>>)[player];
  Object.assign(p,{goals:0,assists:0,vote:6.5,directRedCards:0});
  d.goals=[];
  if(r.path==="matchReports/fixture-match")d.homePresentPlayerIds=["other-player"];
 }
 const v=structuredClone(rows[7]);v.path="matchReports/fixture-match/versions/2";
 (v.data.data as Record<string,unknown>).homePresentPlayerIds=["other-player"];rows.push(v);
 return rows;
}
test("pagella senza presenza esplicita, confermata da una versione: converte identità senza riscrivere elenchi",()=>{
 const rows=missingAttendanceFixture(),original=structuredClone(rows),p=plan(rows),tmp=p.temporaryIds[0];
 assert.equal(p.appearances,1);assert.equal(p.convertedReports,1);
 for(const path of ["matchReports/fixture-match","matchReports/fixture-match/versions/2"]){
  const d=p.changes.find(c=>c.path===path)!.after!.data as Record<string,unknown>;
  assert.deepEqual(d.homePresentPlayerIds,["other-player"]);
  assert.equal((d.performances as Record<string,Record<string,unknown>>)[tmp].vote,6.5);
  assert.equal((d.performances as Record<string,unknown>)[player],undefined);
  assert.deepEqual(d.goals,[]);
 }
 const v=p.changes.find(c=>c.path.endsWith("/versions/1"))!.after!.data as Record<string,unknown>;
 assert.deepEqual(v.homePresentPlayerIds,[tmp,"other-player"]);assert.deepEqual(rows,original);
});
test("pagella senza presenza: versione mancante, squadra incoerente o voto discordante non autorizzano",()=>{
 const missing=missingAttendanceFixture().filter(r=>!r.path.endsWith("/versions/1"));
 assert.throws(()=>plan(missing),/E4_ATTENDANCE_AMBIGUOUS/);
 for(const patch of [{vote:7},{teamId:"away"},{assists:1},{yellowCards:1}]){
  const rows=missingAttendanceFixture(),d=rows[7].data.data as Record<string,unknown>;
  Object.assign((d.performances as Record<string,Record<string,unknown>>)[player],patch);
  assert.throws(()=>plan(rows),/E4_ATTENDANCE_AMBIGUOUS/);
 }
 const rows=missingAttendanceFixture();(rows[7].data.data as Record<string,unknown>).awayPresentPlayerIds=[player];
 assert.throws(()=>plan(rows),/E4_ATTENDANCE_AMBIGUOUS/);
});
test("non ripara doppioni, presenza avversaria o pagelle senza prova stabile",()=>{
 for(const patch of [{homePresentPlayerIds:[player,player]},{awayPresentPlayerIds:[player]},{goals:[{scorerPlayerId:player,teamId:"home"}]}]){
  const rows=missingAttendanceFixture();Object.assign(report(rows),patch);
  assert.throws(()=>plan(rows),/E4_ATTENDANCE_AMBIGUOUS/);
 }
});

const quizWeekPath="gamesQuizWeeks/fixture-week",quizPath=quizWeekPath+"/questions/q4";
function quizFixture(){
 const rows=fixture();
 rows.push(
  {path:quizWeekPath,data:{status:"published",startsAt:"2020-10-22T08:00:00.000Z",endsAt:"2020-10-29T01:00:00.000Z"}},
  {path:quizPath,data:{id:"q4",kind:"multiple_choice",challengeType:"stats_challenge",questionFamily:"goals",
    prompt:"Chi è il capocannoniere?",answers:["Terzo","Mario De Rossi","Altro","Quarto"],correctAnswerIndex:0,
    explanation:"Terzo è in testa",fingerprint:"goals|terzo",points:100,answerImageUrls:["a","b","c","d"],
    sourceSnapshot:{playerIds:["other-player",player,"other-away"],facts:{value:8},teamIds:["home","away"]}}});
 return rows;
}
test("quiz scaduto, solo fonte: scollega ID mantenendo domanda, punteggi, ordine e altre fonti",()=>{
 const rows=quizFixture(),original=structuredClone(rows),p=plan(rows);
 const c=p.changes.find(c=>c.path===quizPath)!;
 const before=c.before.sourceSnapshot as Record<string,unknown>,after=c.after!.sourceSnapshot as Record<string,unknown>;
 const ids=after.playerIds as string[],marker=ids[1];
 assert.match(marker,/^archived-quiz-source-[a-f0-9]{64}$/);
 assert.ok(p.temporaryIds.includes(marker));
 assert.deepEqual(c.after,{...c.before,sourceSnapshot:{...before,playerIds:["other-player",marker,"other-away"]}});
 assert.ok(!p.changes.some(c=>c.path===quizWeekPath));
 assert.deepEqual(rows,original);
});
test("quiz concluso con data Firestore: consente solo il riferimento esatto alla fonte",()=>{
 const rows=quizFixture();
 const week=rows.find(r=>r.path===quizWeekPath)!;
 week.data.status="closed";
 week.data.startsAt=new Date("2020-10-22T08:00:00Z");
 week.data.endsAt={toMillis:()=>Date.parse("2020-10-29T01:00:00Z")};
 // The pure default contains rejects Date/Firestore types; use the native
 // adapter equivalent for this fixture.
 const contains=(v:unknown,id:string):boolean=>{
  if(typeof v==="string")return v.includes(id);
  if(v instanceof Date||v&&typeof v==="object"&&"toMillis" in v)return false;
  if(Array.isArray(v))return v.some(x=>contains(x,id));
  if(v&&typeof v==="object")return Object.entries(v).some(([k,x])=>k.includes(id)||contains(x,id));
  return false;
 };
 assert.ok(planPlayerCleanupArchive(rows,competition,player,contains).changes.some(c=>c.path===quizPath));
});
test("quiz futuro, bozza, data invalida o settimana assente: blocca",()=>{
 for(const patch of [{status:"draft"},{endsAt:"2999-10-29T01:00:00Z"},{endsAt:"invalid"},{startsAt:"2021-01-01T00:00:00Z"}]){
  const rows=quizFixture();Object.assign(rows.find(r=>r.path===quizWeekPath)!.data,patch);
  assert.throws(()=>plan(rows),/E4_UNSUPPORTED_REFERENCE/);
 }
 assert.throws(()=>plan(quizFixture().filter(r=>r.path!==quizWeekPath)),/E4_UNSUPPORTED_REFERENCE/);
});
test("quiz con riferimenti in fingerprint, risposte, fatti o formato non verificato resta bloccato",()=>{
 for(const patch of [{fingerprint:"goals|"+player},{answers:[player,"other"]},{sourceSnapshot:{playerIds:[player],facts:{leader:player}}},{questionFamily:"unknown"},{correctAnswerIndex:9}]){
  const rows=quizFixture();Object.assign(rows.find(r=>r.path===quizPath)!.data,patch);
  assert.throws(()=>plan(rows),/E4_UNSUPPORTED_REFERENCE/);
 }
});
