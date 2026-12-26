import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { NextRequest } from "next/server";
import { initializeApp, deleteApp, type App } from "firebase-admin/app";
import { getFirestore, Timestamp, type Firestore } from "firebase-admin/firestore";
import { randomUUID } from "node:crypto";
import { POST as assist } from "../app/api/admin/match-assists/route";
import { POST as ordinary } from "../app/api/admin/match-report/route";
import type { MatchWizardData } from "@/src/types/MatchWizardData";

let app: App;
let db: Firestore;
vi.mock("server-only", () => ({}));
vi.mock("@/src/lib/firebaseAdmin", () => ({
  get adminDb() { return db; },
  adminAuth: { verifyIdToken: async (token: string, revoked: boolean) => {
    if (!["alice", "bob"].includes(token)) throw Error("INVALID_TOKEN");
    // Auth is mocked, but the live route passes its checkRevoked flag and reads admins.
    if (revoked === true || revoked === false) return { uid: token };
    throw Error("INVALID_AUTH_CALL");
  } },
}));
const project = "demo-ludi-assist-as2";
let matchId: string, seasonId: string;
type Phase = "regular" | "final";
const phaseRef = (phase: Phase) => db.collection(phase === "regular" ? "matches" : "finalStageMatches").doc(matchId);
const reportRef = (phase: Phase = "regular") => db.collection(phase === "regular" ? "matchReports" : "finalStageMatchReports").doc(matchId);
const jobRef = (phase: Phase = "regular") => db.doc(`matchPublicationJobs/${phase}_${matchId}`);
const identity = () => ({ seasonId, homeTeamId: "home", awayTeamId: "away" });
const performance = (playerId: string, teamId: string, goals: number) => ({
  playerId, teamId, goals, assists: 0, status: "rated" as const, vote: 7, yellowCards: 1, redCards: 0,
});
const reportData = (): MatchWizardData => ({
  matchId, status: "played", homeScore: 1, awayScore: 0,
  homePresentPlayerIds: ["scorer", "helper"], awayPresentPlayerIds: ["opponent"],
  performances: { scorer: performance("scorer","home",1), helper: performance("helper","home",0), opponent: performance("opponent","away",0) },
  goals: [{ id: "goal", scorerPlayerId: "scorer", teamId: "home", minute: 5, type: "action" }],
  mvpPlayerId: "scorer", mvpPhotoUrl: "https://example.test/mvp.png",
});
const stamp = Timestamp.fromMillis(1700000000000);
async function seed(phase: Phase = "regular", withJob = true) {
  await phaseRef(phase).create({ ...identity(), status: "played", published: true, date: "2026-12-20" });
  await reportRef(phase).create({matchId,seasonId,status:"published",version:2,data:reportData(),publishedAt:stamp,updatedAt:stamp});
  if (withJob) await jobRef(phase).create({phase,matchId,seasonId,version:2,status:"completed",attempts:1,error:null,updatedAt:stamp});
}
const entries = (n: number) => [{ playerId:"scorer",assists:0 },{ playerId:"helper",assists:n },{ playerId:"opponent",assists:0 }];
const req = (body: object, token = "alice") => new NextRequest("http://localhost/api/admin/match-assists", {
  method:"POST", headers:{ authorization:`Bearer ${token}`, "content-type":"application/json" }, body:JSON.stringify(body),
});
async function call(action: "inspect"|"save", extra: object = {}, phase: Phase = "regular", token = "alice") {
  const res = await assist(req({action,phase,matchId,seasonId,...(action==="save"?{expectedVersion:2,state:"completed",entries:entries(1)}:{}),...extra},token));
  return {status:res.status,data:await res.json()};
}
beforeAll(async () => {
  if (process.env.GCLOUD_PROJECT !== project || process.env.GOOGLE_CLOUD_PROJECT !== project ||
      process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:18580" ||
      process.env.FIREBASE_AUTH_EMULATOR_HOST !== "127.0.0.1:18590" ||
      process.env.LUDI_AS2_ISOLATED !== "1" || process.env.NODE_ENV !== "test") throw Error("DEMO ONLY");
  app=initializeApp({projectId:project},"assist-as2");
  db=getFirestore(app,"default");
  expect(await db.listCollections()).toHaveLength(0);
  await db.doc("admins/alice").create({active:true});
  await db.doc("admins/bob").create({active:false});
});
beforeEach(async () => {
  matchId=`m-${randomUUID()}`; seasonId=`s-${randomUUID()}`;
  await db.doc(`seasons/${seasonId}`).create({status:"active"});
  await Promise.all(["playerMergeLocks/global","historicalArchiveLocks/global","playerMergeTombstones/helper"].map(p=>db.doc(p).delete()));
});
afterAll(async () => { if(db) await db.terminate(); if(app) await deleteApp(app); });
test("accesso negato a non amministratori, body manipolato rifiutato", async()=>{
  await seed();
  expect((await call("inspect",{},"regular","bad")).status).toBe(403);
  expect((await call("save",{},"regular","bob")).status).toBe(403);
  expect((await call("save",{report:reportData()})).status).toBe(400);
  expect((await reportRef().get()).get("version")).toBe(2);
});
test("inspect è sola lettura e restituisce anche zero da verificare", async()=>{
  await seed();
  const before=await reportRef().get();
  expect(await call("inspect")).toMatchObject({status:200,data:{state:"pending",version:2,rows:expect.arrayContaining([{playerId:"scorer",teamId:"home",goals:1,assists:0,linkedAssists:0,maxAssists:0},{playerId:"helper",teamId:"home",goals:0,assists:0,linkedAssists:0,maxAssists:1},{playerId:"opponent",teamId:"away",goals:0,assists:0,linkedAssists:0,maxAssists:0}])}});
  expect((await reportRef().get()).updateTime?.isEqual(before.updateTime!)).toBe(true);
  expect((await reportRef().collection("versions").get()).empty).toBe(true);
});
test.each(["regular","final"] as const)("salvataggio esclusivo assist, storico e job completato: %s", async phase=>{
  await seed(phase);
  const old=reportData(); const matchBefore=(await phaseRef(phase).get()).data();
  expect(await call("save",{},phase)).toMatchObject({status:200,data:{version:3,state:"completed",changedPlayers:1}});
  const snap=(await reportRef(phase).get()).data()!;
  expect(snap.data).toEqual({...old,performances:{...old.performances,helper:{...old.performances.helper,assists:1}}});
  expect(snap.status).toBe("published"); expect(snap.publishedAt.isEqual(stamp)).toBe(true);
  expect(snap.assistReview).toEqual({state:"completed",reportVersion:3});
  expect((await phaseRef(phase).get()).data()).toEqual(matchBefore);
  expect((await jobRef(phase).get()).data()).toMatchObject({version:3,status:"completed",attempts:1,error:null});
  expect((await reportRef(phase).collection("versions").doc("2").get()).get("data")).toEqual(old);
  const history=await reportRef(phase).collection("versions").doc("3").get();
  expect(history.get("data")).toEqual(snap.data); expect(history.get("revisionKind")).toBe("assists");
  expect(history.get("revisedBy")).toBe("alice");
});
test("legacy senza job, zero completato, ripetizione idempotente", async()=>{
  await seed("regular",false);
  expect(await call("save",{entries:entries(0)})).toMatchObject({status:200,data:{version:3,changedPlayers:0,state:"completed"}});
  expect(await call("save",{expectedVersion:3,entries:entries(0)})).toMatchObject({status:200,data:{version:3,changedPlayers:0}});
  expect((await jobRef().get()).exists).toBe(false);
  expect((await reportRef().collection("versions").get()).size).toBe(2);
});
test("storico esistente non si sovrascrive e collisione della versione blocca",async()=>{
  await seed();
  const old=reportRef().collection("versions").doc("2");
  await old.create({version:2,data:reportData(),original:true});
  const next=reportRef().collection("versions").doc("3");
  await next.create({version:3,collision:true});
  expect(await call("save")).toMatchObject({status:409,data:{code:"VERSION_EXISTS"}});
  expect((await reportRef().get()).get("version")).toBe(2);
  await next.delete();
  expect((await call("save")).status).toBe(200);
  expect((await old.get()).get("original")).toBe(true);
});
test("concorrenza: una sola modifica per la stessa versione",async()=>{
  await seed();
  const outcomes=await Promise.all([call("save"),call("save",{entries:entries(0)})]);
  expect(outcomes.map(o=>o.status).sort()).toEqual([200,409]);
  expect((await reportRef().get()).get("version")).toBe(3);
  expect((await reportRef().collection("versions").get()).size).toBe(2);
});
test("editor ordinario senza versione o con versione obsoleta non sovrascrive",async()=>{
  await seed();
  expect((await call("save")).status).toBe(200);
  const body={action:"publish",phase:"regular",matchId,report:reportData(),expectedMatch:identity()};
  for(const extra of [{},{expectedVersion:2}]){
    const res=await ordinary(req({...body,...extra}));
    expect(res.status).toBe(409); expect((await res.json()).code).toBe("STALE_VERSION");
  }
  expect((await reportRef().get()).get("data.performances.helper.assists")).toBe(1);
  const res=await ordinary(req({...body,expectedVersion:3}));
  expect(res.status).toBe(200);
  expect((await call("inspect")).status).toBe(409); // republish starts regular processing
});
test("blocchi manutenzione, archivio, elaborazioni e giocatori unificati",async()=>{
  await seed();
  for(const [path,value,status,code] of [
    ["playerMergeLocks/global",{token:"busy"},503,"PLAYER_MERGE_BUSY"],
    ["historicalArchiveLocks/global",{token:"busy"},409,"ARCHIVE_BUSY"],
    [`matchPublicationLocks/${seasonId}`,{expiresAtMs:Date.now()+60000},409,"PUBLICATION_BUSY"],
    ["playerMergeTombstones/helper",{targetPlayerId:"other"},409,"STALE_REPORT_PLAYER"],
  ] as const){
    const ref=db.doc(path); await ref.create(value);
    try { expect(await call("save")).toMatchObject({status,data:{code}}); }
    finally { await ref.delete(); }
  }
  for(const status of ["pending","running","failed"]){
    await jobRef().update({status});
    expect(await call("save")).toMatchObject({status:409,data:{code:"PUBLICATION_BUSY"}});
  }
  expect((await reportRef().get()).get("version")).toBe(2);
  expect((await reportRef().collection("versions").get()).empty).toBe(true);
});
test("stagione chiusa, errata, scope fase e risultato errato non autorizzati",async()=>{
  await seed();
  expect(await call("save",{seasonId:"elsewhere"})).toMatchObject({status:409,data:{code:"STALE_MATCH"}});
  expect((await call("save",{},"final")).status).toBe(409);
  expect(await call("save",{entries:entries(2)})).toMatchObject({status:409,data:{code:"PLAYER_ASSIST_LIMIT"}});
  await db.doc(`seasons/${seasonId}`).update({status:"completed"});
  expect(await call("save")).toMatchObject({status:409,data:{code:"SEASON_CLOSED"}});
  expect((await reportRef().get()).get("version")).toBe(2);
});

test("AS5: sessione su tre gare, parziale, zero verificato, skip e dati isolati", async () => {
  const { startAssistSession, currentSessionItem, finishSessionItem, summarizeSession } = await import("@/src/services/match/QuickAssistSession");
  const { initialAssistValues, adjustAssist, getAssistFormEntries } = await import("@/src/services/match/QuickAssistForm");
  const a = matchId;
  await seed("regular");
  matchId = `m-${randomUUID()}`; const b = matchId;
  await seed("regular");
  matchId = `m-${randomUUID()}`; const c = matchId;
  await seed("final");
  const fixtures = [a,b,c].map((id,i)=>({
    target:{phase:i===2?"final" as const:"regular" as const,matchId:id,seasonId},
    teamNames:{home:"Home",away:"Away"},label:id,state:"pending" as const,
  }));
  let session = startAssistSession(fixtures);
  matchId = currentSessionItem(session)!.target.matchId;
  const before = (await reportRef().get()).data()!;
  const preview = (await call("inspect")).data;
  const values = adjustAssist(preview,initialAssistValues(preview.rows),"helper",1);
  const payload = getAssistFormEntries(preview,values);
  expect(payload).not.toBeNull();
  const saved = await call("save",{state:"in_progress",expectedVersion:preview.version,entries:payload});
  expect(saved).toMatchObject({status:200,data:{state:"in_progress",version:3}});
  session = finishSessionItem(session,currentSessionItem(session)!.target,saved.data.state);
  expect((await reportRef().get()).get("data")).toEqual({...before.data,performances:{...before.data.performances,helper:{...before.data.performances.helper,assists:1}}});
  expect((await jobRef().get()).get("status")).toBe("completed");
  matchId = currentSessionItem(session)!.target.matchId;
  const second = await call("inspect");
  expect(second).toMatchObject({status:200,data:{version:2,state:"pending"}});
  const zero = getAssistFormEntries(second.data,initialAssistValues(second.data.rows));
  const complete = await call("save",{expectedVersion:second.data.version,entries:zero,state:"completed"});
  expect(complete).toMatchObject({status:200,data:{version:3,state:"completed",changedPlayers:0}});
  session = finishSessionItem(session,currentSessionItem(session)!.target,complete.data.state);
  matchId = currentSessionItem(session)!.target.matchId;
  const untouched = await reportRef("final").get();
  session = finishSessionItem(session,currentSessionItem(session)!.target,"skipped");
  expect(summarizeSession(session)).toEqual({completed:1,partial:1,skipped:1,remaining:0});
  expect((await reportRef("final").get()).updateTime?.isEqual(untouched.updateTime!)).toBe(true);
  expect((await reportRef("final").collection("versions").get()).empty).toBe(true);
  matchId = a;
  const reopen = await call("inspect");
  expect(reopen.data).toMatchObject({version:3,state:"in_progress"});
  const finish = await call("save",{expectedVersion:3,entries:getAssistFormEntries(reopen.data,initialAssistValues(reopen.data.rows)),state:"completed"});
  expect(finish).toMatchObject({status:200,data:{version:4,state:"completed",changedPlayers:0}});
  matchId = b;
  expect((await call("inspect")).data).toMatchObject({version:3,state:"completed"});
});

test("AS5: errore concorrente nella seconda gara non altera la prima o la coda", async () => {
  const { startAssistSession,currentSessionItem,finishSessionItem,summarizeSession } = await import("@/src/services/match/QuickAssistSession");
  const first=matchId; await seed();
  matchId=`m-${randomUUID()}`; const second=matchId; await seed();
  let s=startAssistSession([first,second].map(id=>({target:{phase:"regular" as const,matchId:id,seasonId},teamNames:{},label:id,state:"pending" as const})));
  matchId=first;
  expect((await call("save")).status).toBe(200);
  s=finishSessionItem(s,currentSessionItem(s)!.target,"completed");
  matchId=second;
  const v=(await call("inspect")).data.version;
  expect((await call("save",{entries:entries(0)})).status).toBe(200);
  expect(await call("save",{expectedVersion:v})).toMatchObject({status:409,data:{code:"STALE_VERSION"}});
  expect(currentSessionItem(s)?.target.matchId).toBe(second);
  expect(summarizeSession(s)).toEqual({completed:1,partial:0,skipped:0,remaining:1});
  expect((await reportRef().get()).get("data.performances.helper.assists")).toBe(0);
  matchId=first;
  expect((await reportRef().get()).get("data.performances.helper.assists")).toBe(1);
});

test.each(["regular","final"] as const)("M04E4E3B assist %s: B2 blocca versione, job e storico",async phase=>{
  await seed(phase);
  const marker=db.doc("individualPlayerSeasonTombstones/sp_"+Buffer.from(JSON.stringify([seasonId,"helper"])).toString("base64url"));
  await marker.set({synthetic:true});
  const before=(await reportRef(phase).get()).data(), job=(await jobRef(phase).get()).data();
  expect(await call("save",{},phase)).toMatchObject({status:409,data:{code:"INDIVIDUAL_SEASON_ARCHIVED"}});
  expect((await reportRef(phase).get()).data()).toEqual(before);
  expect((await jobRef(phase).get()).data()).toEqual(job);
  expect((await reportRef(phase).collection("versions").get()).empty).toBe(true);
  await marker.delete();
  expect((await call("save",{},phase)).status).toBe(200);
});
