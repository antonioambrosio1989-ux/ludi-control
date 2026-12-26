import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import type { Firestore } from "firebase-admin/firestore";
import type { App } from "firebase-admin/app";

// Import the real route with only authentication and database initialization replaced.
// This test must never use production credentials or a non-loopback endpoint.
const projectId = "demo-ludi-player-merge-v3";
let db: Firestore;
let app: App;
let post: typeof import("@/app/api/admin/player-merge/route").POST;
vi.mock("server-only",()=>({}));
vi.mock("@/src/lib/requireAdminApi",()=>({requireAdminApi:async(request:Request)=>{
  if(request.headers.get("authorization")!=="Bearer demo") throw new Error("FORBIDDEN");
  return {uid:"demo-admin"};
}}));
vi.mock("@/src/lib/firebaseAdmin",()=>({get adminDb(){return db;}}));

beforeAll(async()=>{
  if(process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:8188") throw new Error("EMULATORE DEMO OBBLIGATORIO");
  if(process.env.GCLOUD_PROJECT!==projectId) throw new Error("PROGETTO DEMO OBBLIGATORIO");
  vi.stubEnv("LUDI_PLAYER_MERGE_ENABLED","true");
  vi.stubEnv("LUDI_PLAYER_MERGE_V3_DEMO","true");
  const {initializeApp}=await import("firebase-admin/app");
  const {getFirestore}=await import("firebase-admin/firestore");
  app=initializeApp({projectId},"player-merge-v3-demo");
  db=getFirestore(app,"default");
  post=(await import("@/app/api/admin/player-merge/route")).POST;
});
afterAll(async()=>{
  vi.unstubAllEnvs();
  if(db) await db.terminate();
  if(app) await (await import("firebase-admin/app")).deleteApp(app);
});
async function request(action:string,targetPlayerId:string,sourcePlayerId:string,planDigest?:string,auth=true){
  const res=await post(new Request("http://localhost/api/admin/player-merge",{method:"POST",headers:{"Content-Type":"application/json",...(auth?{Authorization:"Bearer demo"}:{})},body:JSON.stringify({action,targetPlayerId,sourcePlayerId,planDigest})}) as NextRequest);
  return {status:res.status,data:await res.json()};
}
const key=(season:string,player:string)=>"sp_"+Buffer.from(JSON.stringify([season,player])).toString("base64url");
async function seed(overlap=false,transfer=false){
  const tag=randomUUID(),target="t_"+tag,source="s_"+tag,season="season_"+tag,roster="roster_"+tag;
  const record={seasonId:season,playerId:source,teamId:"team",role:"Portiere",status:"inactive",leftAt:"2026-10-01",inactivePeriods:[{from:"2026-10-01"}],...(transfer?{transferHistory:[{playerId:source}]}:{})};
  await Promise.all([
    db.doc(`players/${target}`).set({firstName:"Mario",lastName:"Rossi",competitionId:"demo"}),
    db.doc(`players/${source}`).set({firstName:"Mario",lastName:"Rossi",competitionId:"demo"}),
    db.doc(`playerPrivateProfiles/${source}`).set({birthYear:1990}),
    db.doc(`seasonPlayers/${roster}`).set(record),
    db.doc(`seasonPlayerKeys/${key(season,source)}`).set({seasonId:season,playerId:source,seasonPlayerId:roster}),
    db.doc(`matchReports/report_${tag}`).set({players:[{playerId:source,goals:2}]}),
  ]);
  if(overlap) await Promise.all([
    db.doc(`seasonPlayers/target_${roster}`).set({...record,playerId:target}),
    db.doc(`seasonPlayerKeys/${key(season,target)}`).set({seasonId:season,playerId:target,seasonPlayerId:`target_${roster}`}),
  ]);
  return {tag,target,source,season,roster,record};
}
describe("V3-A real route on isolated Firestore",()=>{
  it("blocks unknown nested source references even below missing ancestors", async()=>{
    const x=await seed();
    const p=await request("preview",x.target,x.source);
    expect(p.status).toBe(200);
    const ref=db.doc(`unknownRoot/missing_${x.tag}/customNested/missing/deeper/ref`);
    await ref.set({nested:[{playerId:x.source}]});
    try {
      expect((await request("preview",x.target,x.source)).status).toBe(409);
      expect((await request("apply",x.target,x.source,p.data.planDigest)).status).toBe(409);
      expect((await db.doc(`players/${x.source}`).get()).exists).toBe(true);
    } finally { await ref.delete(); }
  });
  it("rejects unauthenticated requests and apply without a preview",async()=>{
    const x=await seed();
    expect((await request("preview",x.target,x.source,undefined,false)).status).toBe(403);
    expect((await request("apply",x.target,x.source)).status).toBe(409);
    expect((await db.doc(`players/${x.source}`).get()).exists).toBe(true);
  });
  it("preview is read-only; confirmed plan preserves membership history, report and backup",async()=>{
    const x=await seed();
    const p=await request("preview",x.target,x.source);
    expect(p.status).toBe(200); expect(p.data.applyAllowed).toBe(true);
    expect((await db.doc(`players/${x.source}`).get()).exists).toBe(true);
    const r=await request("apply",x.target,x.source,p.data.planDigest);
    expect(r.status).toBe(200);expect(r.data.completed).toBe(true);
    expect((await db.doc(`players/${x.source}`).get()).exists).toBe(false);
    expect((await db.doc(`players/${x.target}`).get()).get("birthYear")).toBeUndefined();
    expect((await db.doc(`playerPrivateProfiles/${x.target}`).get()).get("birthYear")).toBe(1990);
    const membership=(await db.doc(`seasonPlayers/${x.roster}`).get()).data();
    expect(membership).toMatchObject({...x.record,playerId:x.target});
    expect((await db.doc(`seasonPlayerKeys/${key(x.season,x.source)}`).get()).exists).toBe(false);
    expect((await db.doc(`seasonPlayerKeys/${key(x.season,x.target)}`).get()).get("seasonPlayerId")).toBe(x.roster);
    expect((await db.doc(`matchReports/report_${x.tag}`).get()).get("players")).toEqual([{playerId:x.target,goals:2}]);
    const backups=await db.collection(`playerMergeAudits/${r.data.auditId}/playerMergeBackupDocuments`).get();
    expect(backups.size).toBe(p.data.documentsAffected);
    expect(backups.docs.some(d=>d.get("path")===`seasonPlayers/${x.roster}`&&d.get("before.playerId")===x.source)).toBe(true);
  });
  it("blocks stale confirmation after a document changes",async()=>{
    const x=await seed();const p=await request("preview",x.target,x.source);
    expect(p.status).toBe(200);
    await db.doc(`matchReports/report_${x.tag}`).update({players:[{playerId:x.source,goals:3}]});
    expect((await request("apply",x.target,x.source,p.data.planDigest)).status).toBe(409);
    expect((await db.doc(`players/${x.source}`).get()).exists).toBe(true);
  });
  it("blocks overlapping memberships",async()=>{
    const x=await seed(true);expect((await request("preview",x.target,x.source)).status).toBe(409);
    expect((await db.doc(`seasonPlayers/${x.roster}`).get()).exists).toBe(true);
  });
  it("blocks embedded transfer history and unknown references",async()=>{
    const x=await seed(false,true);expect((await request("preview",x.target,x.source)).status).toBe(409);
    const y=await seed();await db.doc(`seasonTransfers/transfer_${y.tag}`).set({playerId:y.source});
    expect((await request("preview",y.target,y.source)).status).toBe(409);
  });
  it("migrates a verified transfer without losing the membership ID or history",async()=>{
    const x=await seed();
    const transferId="transfer_"+x.tag;
    const t={id:transferId,playerId:x.source,seasonId:x.season,competitionId:"demo",fromTeamId:"old_team",toTeamId:"team",effectiveDate:"2026-09-01"};
    await db.doc(`seasonPlayers/${x.roster}`).update({initialTeamId:"old_team",transferHistory:[t]});
    await db.doc(`seasonTransfers/${transferId}`).set({...t,seasonPlayerId:x.roster});
    const p=await request("preview",x.target,x.source);expect(p.status).toBe(200);expect(p.data.transfers).toBe(1);
    const r=await request("apply",x.target,x.source,p.data.planDigest);expect(r.status).toBe(200);
    expect((await db.doc(`seasonPlayers/${x.roster}`).get()).data()).toMatchObject({...x.record,playerId:x.target,initialTeamId:"old_team",transferHistory:[{...t,playerId:x.target}]});
    expect((await db.doc(`seasonTransfers/${transferId}`).get()).data()).toEqual({...t,playerId:x.target,seasonPlayerId:x.roster});
    const backups=await db.collection(`playerMergeAudits/${r.data.auditId}/playerMergeBackupDocuments`).get();
    expect(backups.docs.some(d=>d.get("path")===`seasonTransfers/${transferId}`&&d.get("before.playerId")===x.source)).toBe(true);
  });
  it("blocks a mismatching transfer document",async()=>{
    const x=await seed();const transferId="transfer_"+x.tag;
    const t={id:transferId,playerId:x.source,seasonId:x.season,competitionId:"demo",fromTeamId:"old_team",toTeamId:"team",effectiveDate:"2026-09-01"};
    await db.doc(`seasonPlayers/${x.roster}`).update({initialTeamId:"old_team",transferHistory:[t]});
    await db.doc(`seasonTransfers/${transferId}`).set({...t,seasonPlayerId:x.roster,effectiveDate:"2026-09-02"});
    expect((await request("preview",x.target,x.source)).status).toBe(409);
    expect((await db.doc(`players/${x.source}`).get()).exists).toBe(true);
  });
  it("disallows apply when demo flag is absent even with legacy flag enabled",async()=>{
    const x=await seed();const p=await request("preview",x.target,x.source);expect(p.status).toBe(200);
    vi.stubEnv("LUDI_PLAYER_MERGE_V3_DEMO","false");
    try {expect((await request("apply",x.target,x.source,p.data.planDigest)).status).toBe(403);}
    finally {vi.stubEnv("LUDI_PLAYER_MERGE_V3_DEMO","true");}
  });
});

async function restore(action:string,auditId:string,restoreDigest?:string,auth=true){
  const res=await post(new Request("http://localhost/api/admin/player-merge",{method:"POST",headers:{"Content-Type":"application/json",...(auth?{Authorization:"Bearer demo"}:{})},body:JSON.stringify({action,auditId,restoreDigest,confirmation:"RIPRISTINA"})}) as NextRequest);
  return {status:res.status,data:await res.json()};
}
async function mergedForRestore(){
  const x=await seed();
  const transferId="transfer_"+x.tag;
  const t={id:transferId,playerId:x.source,seasonId:x.season,competitionId:"demo",fromTeamId:"old_team",toTeamId:"team",effectiveDate:"2026-09-01"};
  await db.doc(`seasonPlayers/${x.roster}`).update({initialTeamId:"old_team",transferHistory:[t]});
  await db.doc(`seasonTransfers/${transferId}`).set({...t,seasonPlayerId:x.roster});
  const p=await request("preview",x.target,x.source);expect(p.status).toBe(200);
  const r=await request("apply",x.target,x.source,p.data.planDigest);expect(r.status).toBe(200);
  return {...x,auditId:r.data.auditId as string,transferId};
}
describe("V3-C controlled restoration",()=>{
  it("restores exact backup documents atomically, including transfers and deleted profiles",async()=>{
    const x=await mergedForRestore();
    const backups=await db.collection(`playerMergeAudits/${x.auditId}/playerMergeBackupDocuments`).get();
    const p=await restore("restore-preview",x.auditId);expect(p.status).toBe(200);
    expect((await db.doc(`players/${x.source}`).get()).exists).toBe(false);
    const r=await restore("restore-apply",x.auditId,p.data.restoreDigest);expect(r.status).toBe(200);expect(r.data.restored).toBe(true);
    for(const doc of backups.docs){
      const b=doc.data();const now=await db.doc(b.path).get();
      expect(now.exists).toBe(b.existed);
      if(b.existed) expect(now.data()).toEqual(b.before);
    }
    expect((await db.doc(`playerMergeAudits/${x.auditId}`).get()).get("status")).toBe("restored");
    expect((await restore("restore-apply",x.auditId,p.data.restoreDigest)).status).toBe(409);
  });
  it("rejects unauthorized, missing and forged confirmation",async()=>{
    const x=await mergedForRestore();
    expect((await restore("restore-preview",x.auditId,undefined,false)).status).toBe(403);
    expect((await restore("restore-apply",x.auditId)).status).toBe(409);
    expect((await restore("restore-apply",x.auditId,"0".repeat(64))).status).toBe(409);
    expect((await db.doc(`players/${x.source}`).get()).exists).toBe(false);
  });
  it("blocks later report modifications without partial restoration",async()=>{
    const x=await mergedForRestore();const p=await restore("restore-preview",x.auditId);expect(p.status).toBe(200);
    await db.doc(`matchReports/report_${x.tag}`).update({players:[{playerId:x.target,goals:9}]});
    expect((await restore("restore-apply",x.auditId,p.data.restoreDigest)).status).toBe(409);
    expect((await db.doc(`players/${x.source}`).get()).exists).toBe(false);
    expect((await db.doc(`seasonTransfers/${x.transferId}`).get()).get("playerId")).toBe(x.target);
  });
  it("blocks modified backup and refuses non-demo restore",async()=>{
    const x=await mergedForRestore();
    vi.stubEnv("LUDI_PLAYER_MERGE_V3_DEMO","false");
    try {expect((await restore("restore-preview",x.auditId)).status).toBe(403);}
    finally {vi.stubEnv("LUDI_PLAYER_MERGE_V3_DEMO","true");}
    await db.doc(`playerMergeAudits/${x.auditId}/playerMergeBackupDocuments/0`).update({tampered:true});
    expect((await restore("restore-preview",x.auditId)).status).toBe(409);
  });
});


describe("V3-D1 global merge and restoration mutex",()=>{
  it("only one concurrent acquisition succeeds; foreign token cannot release",async()=>{
    const {acquirePlayerMergeLock,releasePlayerMergeLock,PLAYER_MERGE_LOCK_PATH}=await import("@/src/services/player/playerMergeLock");
    const attempts=await Promise.allSettled([acquirePlayerMergeLock(db,"apply"),acquirePlayerMergeLock(db,"restore-apply")]);
    const winners=attempts.filter((a):a is PromiseFulfilledResult<string>=>a.status==="fulfilled");
    expect(winners).toHaveLength(1);
    try {
      await expect(releasePlayerMergeLock(db,"foreign-token")).rejects.toThrow();
      expect((await db.doc(PLAYER_MERGE_LOCK_PATH).get()).get("token")).toBe(winners[0].value);
    } finally {await releasePlayerMergeLock(db,winners[0].value);}
    expect((await db.doc(PLAYER_MERGE_LOCK_PATH).get()).exists).toBe(false);
  });
  it("blocks both apply routes while occupied, but allows read-only previews",async()=>{
    const {acquirePlayerMergeLock,releasePlayerMergeLock,PLAYER_MERGE_LOCK_PATH}=await import("@/src/services/player/playerMergeLock");
    const x=await seed(); const y=await mergedForRestore();
    const p=await request("preview",x.target,x.source); expect(p.status).toBe(200);
    const q=await restore("restore-preview",y.auditId);expect(q.status).toBe(200);
    const token=await acquirePlayerMergeLock(db,"apply");
    try {
      expect((await request("preview",x.target,x.source)).status).toBe(200);
      expect((await restore("restore-preview",y.auditId)).status).toBe(200);
      expect((await request("apply",x.target,x.source,p.data.planDigest)).status).toBe(409);
      expect((await restore("restore-apply",y.auditId,q.data.restoreDigest)).status).toBe(409);
      expect((await db.doc(PLAYER_MERGE_LOCK_PATH).get()).get("token")).toBe(token);
      expect((await db.doc(`players/${x.source}`).get()).exists).toBe(true);
      expect((await db.doc(`players/${y.source}`).get()).exists).toBe(false);
    } finally {await releasePlayerMergeLock(db,token);}
  });
  it("releases its lock after stale plan rejection and successful apply",async()=>{
    const {PLAYER_MERGE_LOCK_PATH}=await import("@/src/services/player/playerMergeLock");
    const x=await seed();const p=await request("preview",x.target,x.source);expect(p.status).toBe(200);
    await db.doc(`matchReports/report_${x.tag}`).update({players:[{playerId:x.source,goals:4}]});
    expect((await request("apply",x.target,x.source,p.data.planDigest)).status).toBe(409);
    expect((await db.doc(PLAYER_MERGE_LOCK_PATH).get()).exists).toBe(false);
    const fresh=await request("preview",x.target,x.source);expect(fresh.status).toBe(200);
    const applied=await request("apply",x.target,x.source,fresh.data.planDigest);expect(applied.status).toBe(200);
    expect((await db.doc(PLAYER_MERGE_LOCK_PATH).get()).exists).toBe(false);
    const q=await restore("restore-preview",applied.data.auditId);expect(q.status).toBe(200);
    expect((await restore("restore-apply",applied.data.auditId,q.data.restoreDigest)).status).toBe(200);
    expect((await db.doc(PLAYER_MERGE_LOCK_PATH).get()).exists).toBe(false);
  });
  it("rejects a missing or wrong lock inside the write transaction",async()=>{
    const {acquirePlayerMergeLock,releasePlayerMergeLock,requirePlayerMergeLock}=await import("@/src/services/player/playerMergeLock");
    await expect(db.runTransaction(tx=>requirePlayerMergeLock(db,tx,undefined,"apply"))).rejects.toThrow();
    const token=await acquirePlayerMergeLock(db,"restore-apply");
    try {await expect(db.runTransaction(tx=>requirePlayerMergeLock(db,tx,token,"apply"))).rejects.toThrow();}
    finally {await releasePlayerMergeLock(db,token);}
  });
});

describe("V3-D2C2 tombstones",()=>{
  it("creates marker atomically and removes it on controlled restoration",async()=>{
    const x=await seed(); const ref=db.doc(`playerMergeTombstones/${x.source}`);
    const p=await request("preview",x.target,x.source); expect(p.status).toBe(200);
    expect((await ref.get()).exists).toBe(false);
    const r=await request("apply",x.target,x.source,p.data.planDigest); expect(r.status).toBe(200);
    expect((await ref.get()).data()).toEqual({targetPlayerId:x.target,version:"v3-d2c2"});
    expect((await db.doc(`players/${x.source}`).get()).exists).toBe(false);
    const q=await restore("restore-preview",r.data.auditId); expect(q.status).toBe(200);
    expect((await restore("restore-apply",r.data.auditId,q.data.restoreDigest)).status).toBe(200);
    expect((await ref.get()).exists).toBe(false);
    expect((await db.doc(`players/${x.source}`).get()).exists).toBe(true);
  });
  it("rejects already merged identities and altered markers",async()=>{
    const x=await seed(); const ref=db.doc(`playerMergeTombstones/${x.source}`);
    await ref.create({targetPlayerId:x.target,version:"v3-d2c2"});
    expect((await request("preview",x.target,x.source)).status).toBe(409);
    expect((await request("preview",x.source,x.target)).status).toBe(409);
    const y=await mergedForRestore();
    await db.doc(`playerMergeTombstones/${y.source}`).update({targetPlayerId:"wrong"});
    expect((await restore("restore-preview",y.auditId)).status).toBe(409);
    expect((await db.doc(`players/${y.source}`).get()).exists).toBe(false);
  });
});


describe("V3-D2C4A merge barriers for publication and live operations",()=>{
  it("blocks both apply operations for unfinished jobs and outstanding leases, including expired leases",async()=>{
    const {acquirePlayerMergeLock,releasePlayerMergeLock,PLAYER_MERGE_LOCK_PATH}=await import("@/src/services/player/playerMergeLock");
    const ref=db.doc(`matchPublicationJobs/barrier_${randomUUID()}`);
    const lease=db.doc(`matchPublicationLocks/barrier_${randomUUID()}`);
    try {
      for(const status of ["pending","running","failed"]){
        await ref.set({status});
        for(const action of ["apply","restore-apply"] as const)
          await expect(acquirePlayerMergeLock(db,action)).rejects.toThrow("Elaborazioni tabellini non concluse");
        expect((await db.doc(PLAYER_MERGE_LOCK_PATH).get()).exists).toBe(false);
      }
      await ref.set({status:"completed"});
      await lease.set({expiresAtMs:1});
      await expect(acquirePlayerMergeLock(db,"apply")).rejects.toThrow("Elaborazioni tabellini non concluse");
      await lease.delete();
      const token=await acquirePlayerMergeLock(db,"apply");
      await releasePlayerMergeLock(db,token);
    } finally {await Promise.all([ref.delete(),lease.delete()]);}
  });
  it("blocks active competition locks and legacy live matches without a lock",async()=>{
    const {acquirePlayerMergeLock,releasePlayerMergeLock,PLAYER_MERGE_LOCK_PATH}=await import("@/src/services/player/playerMergeLock");
    const refs=[db.doc(`liveCenterState/barrier_${randomUUID()}`),db.doc(`matches/barrier_${randomUUID()}`),db.doc(`finalStageMatches/barrier_${randomUUID()}`)];
    try {
      for(const [index,ref] of refs.entries()){
        await ref.set(index===0?{active:true}:{status:"live"});
        for(const action of ["apply","restore-apply"] as const)
          await expect(acquirePlayerMergeLock(db,action)).rejects.toThrow("Partita LIVE in corso");
        expect((await db.doc(PLAYER_MERGE_LOCK_PATH).get()).exists).toBe(false);
        await ref.set(index===0?{active:false}:{status:"finished"});
      }
      const token=await acquirePlayerMergeLock(db,"restore-apply");
      await releasePlayerMergeLock(db,token);
    } finally {await Promise.all(refs.map(ref=>ref.delete()));}
  });
});


describe("V3-D2C4B1 historical archive mutex", () => {
  it("rejects merge and restore during archive operations and rejects archive acquisition during merge", async () => {
    const {acquireHistoricalArchiveLock,releaseHistoricalArchiveLock}=await import("@/src/services/season/historicalArchiveLock");
    const {acquirePlayerMergeLock,releasePlayerMergeLock}=await import("@/src/services/player/playerMergeLock");
    const token=await acquireHistoricalArchiveLock(db,"demo-admin","replace");
    try {
      for(const action of ["apply","restore-apply"] as const)
        await expect(acquirePlayerMergeLock(db,action)).rejects.toThrow("Archivio storico");
      await expect(acquireHistoricalArchiveLock(db,"demo-admin","delete")).rejects.toThrow("ARCHIVE_BUSY");
      await expect(releaseHistoricalArchiveLock(db,"other-admin",token)).rejects.toThrow("ARCHIVE_LOCK_NOT_OWNED");
      await expect(releaseHistoricalArchiveLock(db,"demo-admin","wrong")).rejects.toThrow("ARCHIVE_LOCK_NOT_OWNED");
    } finally { await releaseHistoricalArchiveLock(db,"demo-admin",token); }
    const merge=await acquirePlayerMergeLock(db,"restore-apply");
    try { await expect(acquireHistoricalArchiveLock(db,"demo-admin","import")).rejects.toThrow("PLAYER_MERGE_BUSY"); }
    finally { await releasePlayerMergeLock(db,merge); }
  });
  it("allows only one acquisition in a race between merge and archive", async () => {
    const {acquireHistoricalArchiveLock,releaseHistoricalArchiveLock}=await import("@/src/services/season/historicalArchiveLock");
    const {acquirePlayerMergeLock,releasePlayerMergeLock}=await import("@/src/services/player/playerMergeLock");
    const [archive,merge]=await Promise.allSettled([acquireHistoricalArchiveLock(db,"demo-admin","import"),acquirePlayerMergeLock(db,"apply")]);
    try { expect([archive,merge].filter(r=>r.status==="fulfilled")).toHaveLength(1); }
    finally {
      if(archive.status==="fulfilled") await releaseHistoricalArchiveLock(db,"demo-admin",archive.value);
      if(merge.status==="fulfilled") await releasePlayerMergeLock(db,merge.value);
    }
  });
  it("requires admin authorization and the exact token on the real lock API",async()=>{
    const {POST}=await import("@/app/api/admin/historical-archive-lock/route");
    const call=(data:object,authorized=true)=>POST(new Request("http://localhost/api/admin/historical-archive-lock",{method:"POST",headers:{"Content-Type":"application/json",...(authorized?{Authorization:"Bearer demo"}:{})},body:JSON.stringify(data)}) as NextRequest);
    expect((await call({action:"acquire",operation:"import"},false)).status).toBe(403);
    expect((await call({action:"acquire",operation:"invalid"})).status).toBe(400);
    const result=await call({action:"acquire",operation:"rename"}); expect(result.status).toBe(200);
    const {token}=await result.json();
    try {
      expect((await call({action:"acquire",operation:"delete"})).status).toBe(409);
      expect((await call({action:"release",token:randomUUID()})).status).toBe(409);
    } finally { expect((await call({action:"release",token})).status).toBe(200); }
  });
});


describe("V3-D3 automation barriers", () => {
  it("blocks both merge actions for every active or orphaned automation/quiz lease", async () => {
    const {acquirePlayerMergeLock,releasePlayerMergeLock}=await import("@/src/services/player/playerMergeLock");
    for (const root of ["playerMergeAutomationLocks", "gamesQuizGenerationLocks"]) {
      const ref=db.doc(`${root}/${randomUUID()}`);
      await ref.create({expiresAtMs:1,kind:"test"});
      try {
        for (const action of ["apply","restore-apply"] as const)
          await expect(acquirePlayerMergeLock(db,action)).rejects.toThrow("Automatismi in corso");
      } finally { await ref.delete(); }
    }
    const token=await acquirePlayerMergeLock(db,"apply");
    await releasePlayerMergeLock(db,token);
  });
  it("quiz generation and the real merge mutex cannot overlap in either direction", async () => {
    const {withWeeklyQuizGenerationLock}=await import("@/src/server/games/quiz/WeeklyQuizGenerationLock");
    const {acquirePlayerMergeLock,releasePlayerMergeLock}=await import("@/src/services/player/playerMergeLock");
    await withWeeklyQuizGenerationLock("demo-season","demo-quiz",async assertOwnership=>{
      await expect(acquirePlayerMergeLock(db,"apply")).rejects.toThrow("Automatismi in corso");
      await db.runTransaction(assertOwnership);
    });
    const token=await acquirePlayerMergeLock(db,"restore-apply");
    try {
      await expect(withWeeklyQuizGenerationLock("demo-season","demo-quiz",async()=>true)).rejects.toThrow("PLAYER_MERGE_BUSY");
      expect((await db.collection("gamesQuizGenerationLocks").get()).empty).toBe(true);
    } finally { await releasePlayerMergeLock(db,token); }
  });
  it("allows only one acquisition in a race between quiz generation and merge", async () => {
    const {withWeeklyQuizGenerationLock}=await import("@/src/server/games/quiz/WeeklyQuizGenerationLock");
    const {acquirePlayerMergeLock,releasePlayerMergeLock}=await import("@/src/services/player/playerMergeLock");
    let release!:()=>void; const pause=new Promise<void>(resolve=>{release=resolve;});
    let entered!:()=>void; const started=new Promise<void>(resolve=>{entered=resolve;});
    const quiz=withWeeklyQuizGenerationLock("demo-season","demo-quiz",async()=>{entered();await pause;return true;});
    // Observe either entry or rejection, without waiting forever for a blocked worker.
    const quizState=Promise.race([started.then(()=>true),quiz.then(()=>true,()=>false)]);
    const merge=acquirePlayerMergeLock(db,"apply");
    const [quizEntered,mergeResult]=await Promise.all([quizState,merge.then(token=>({token}),()=>({token:null}))]);
    try { expect(Number(quizEntered)+Number(!!mergeResult.token)).toBe(1); }
    finally { release(); await Promise.allSettled([quiz]); if(mergeResult.token) await releasePlayerMergeLock(db,mergeResult.token); }
  });
});


describe("V3-E operation history and controlled recovery", () => {
  async function operations(input: Record<string, unknown>, authorized = true) {
    const res = await post(new Request("http://localhost/api/admin/player-merge", {method:"POST", headers:{"Content-Type":"application/json", ...(authorized ? {Authorization:"Bearer demo"} : {})}, body:JSON.stringify(input)}) as NextRequest);
    return {status:res.status, data:await res.json()};
  }
  it("lists sanitized recent audits, exposes eligibility only in demo and refuses unauthorized history", async () => {
    const x = await mergedForRestore();
    expect((await operations({action:"history"},false)).status).toBe(403);
    const h = await operations({action:"history"});
    expect(h.status).toBe(200);
    const row = h.data.history.find((row: {auditId:string}) => row.auditId === x.auditId);
    expect(row).toMatchObject({sourcePlayerId:x.source,targetPlayerId:x.target,eligible:true,status:"completed"});
    expect(row).not.toHaveProperty("affectedPaths");
    expect(row).not.toHaveProperty("planDigest");
    vi.stubEnv("LUDI_PLAYER_MERGE_V3_DEMO","false");
    try {
      const disabled = await operations({action:"history"});
      expect(disabled.data.demoAllowed).toBe(false);
      expect(disabled.data.history.every((row:{eligible:boolean})=>!row.eligible)).toBe(true);
      expect((await operations({action:"recover-merge-lock", confirmation:"OPERAZIONE TERMINATA",recoveryDigest:"0".repeat(64)})).status).toBe(403);
    } finally { vi.stubEnv("LUDI_PLAYER_MERGE_V3_DEMO","true"); }
  });
  it("requires explicit restore confirmation on the server", async () => {
    const x = await mergedForRestore();
    const p = await restore("restore-preview",x.auditId);
    expect(p.status).toBe(200);
    expect((await operations({action:"restore-apply",auditId:x.auditId,restoreDigest:p.data.restoreDigest})).status).toBe(409);
    expect((await restore("restore-apply",x.auditId,p.data.restoreDigest)).status).toBe(200);
  });
  it("blocks later references outside the original write set, including nested quiz snapshots", async () => {
    const x = await mergedForRestore();
    const preview = await restore("restore-preview",x.auditId);
    expect(preview.status).toBe(200);
    const refs = [db.doc(`matchReports/new_${x.tag}`),db.doc(`gamesQuizWeeks/week_${x.tag}/questions/q`),db.doc(`users/u_${x.tag}/settings/preferences`),db.doc(`unknownRoot/missing_${x.tag}/customNested/missing/deeper/ref`)];
    for (const ref of refs) {
      await ref.set({nested:[{playerId:x.target}]});
      try {
        expect((await restore("restore-preview",x.auditId)).status).toBe(409);
        expect((await restore("restore-apply",x.auditId,preview.data.restoreDigest)).status).toBe(409);
        expect((await db.doc(`players/${x.source}`).get()).exists).toBe(false);
      } finally { await ref.delete(); }
    }
    expect((await restore("restore-apply",x.auditId,preview.data.restoreDigest)).status).toBe(200);
  });
  it("only recovers an aged exact merge lock with confirmation; old workers cannot write or release", async () => {
    const {Timestamp}=await import("firebase-admin/firestore");
    const {acquirePlayerMergeLock,requirePlayerMergeLock,releasePlayerMergeLock,PLAYER_MERGE_LOCK_PATH}=await import("@/src/services/player/playerMergeLock");
    const token=await acquirePlayerMergeLock(db,"apply");
    const ref=db.doc(PLAYER_MERGE_LOCK_PATH);
    const other=db.doc(`playerMergeAutomationLocks/${randomUUID()}`);
    try {
      const fresh=await operations({action:"history"});
      expect(fresh.data.recoveryDigest).toBeNull();
      expect(JSON.stringify(fresh.data)).not.toContain(token);
      await ref.update({acquiredAt:Timestamp.fromMillis(Date.now()-16*60_000)});
      const h=await operations({action:"history"});
      expect(h.data.recoveryDigest).toMatch(/^[a-f0-9]{64}$/);
      expect((await operations({action:"recover-merge-lock",recoveryDigest:h.data.recoveryDigest})).status).toBe(409);
      const payload={action:"recover-merge-lock",recoveryDigest:h.data.recoveryDigest,confirmation:"OPERAZIONE TERMINATA"};
      expect((await operations(payload,false)).status).toBe(403);
      await ref.update({acquiredAt:Timestamp.fromMillis(Date.now()-17*60_000)});
      expect((await operations(payload)).status).toBe(409);
      await other.set({kind:"test",token:"hidden-test-token"});
      const next=await operations({action:"history"});
      expect(JSON.stringify(next.data)).not.toContain("hidden-test-token");
      const r=await operations({...payload,recoveryDigest:next.data.recoveryDigest});
      expect(r.status).toBe(200);
      expect((await db.doc(`playerMergeRecoveryAudits/${r.data.recoveryAuditId}`).get()).get("uid")).toBe("demo-admin");
      expect((await other.get()).exists).toBe(true);
      expect((await ref.get()).exists).toBe(false);
      await expect(db.runTransaction(tx=>requirePlayerMergeLock(db,tx,token,"apply"))).rejects.toThrow();
      await expect(releasePlayerMergeLock(db,token)).rejects.toThrow();
      expect((await operations({...payload,recoveryDigest:next.data.recoveryDigest})).status).toBe(409);
    } finally { await other.delete(); await ref.delete(); }
  });
});

describe("V3-F3 real game guard and merge exclusion", () => {
  it("excludes merge and voting administration in both directions", async () => {
    const { withVotingWrite, assertGameWriteUnlocked } = await import("@/src/server/games/PlayerMergeGameWriteGuard");
    const { acquirePlayerMergeLock, releasePlayerMergeLock } = await import("@/src/services/player/playerMergeLock");
    await withVotingWrite(db, async () => {
      await expect(acquirePlayerMergeLock(db, "apply")).rejects.toThrow();
      expect((await db.collection("playerMergeAutomationLocks").where("kind", "==", "voting-admin").get()).size).toBe(1);
    });
    const token = await acquirePlayerMergeLock(db, "apply");
    try {
      const work = vi.fn(async () => 1);
      await expect(withVotingWrite(db, work)).rejects.toThrow("PLAYER_MERGE_BUSY");
      expect(work).not.toHaveBeenCalled();
      await expect(db.runTransaction(tx => assertGameWriteUnlocked(db, tx))).rejects.toThrow("PLAYER_MERGE_BUSY");
    } finally { await releasePlayerMergeLock(db, token); }
    await expect(db.runTransaction(tx => assertGameWriteUnlocked(db, tx))).resolves.toBeUndefined();
  });
  it("rejects stale voting references even after merge has released its lock", async () => {
    const { assertVotingReferencesCurrent } = await import("@/src/server/games/PlayerMergeGameWriteGuard");
    const id = `f3_${randomUUID()}`;
    const marker = db.doc(`playerMergeTombstones/${id}`);
    await marker.set({ sourcePlayerId: id });
    try {
      await expect(db.runTransaction(tx => assertVotingReferencesCurrent(db, tx, [id]))).rejects.toThrow("STALE_VOTING_PLAYER");
    } finally { await marker.delete(); }
    await expect(db.runTransaction(tx => assertVotingReferencesCurrent(db, tx, [id]))).resolves.toBeUndefined();
  });
});


it("V3-G: real Firestore cursor scans more than 500 docs and detects last-page nested reference", async()=>{
  const x=await seed();
  const col=db.collection("gScaleFixture");
  const refs=Array.from({length:601},(_,i)=>col.doc(String(i).padStart(5,"0")));
  try {
    for(let i=0;i<refs.length;i+=200){const batch=db.batch();for(const ref of refs.slice(i,i+200))batch.set(ref,{unrelated:true});await batch.commit();}
    const {readMergePages,MergeScanBudget}=await import("@/src/services/player/playerMergeCollectionInventory");
    expect((await readMergePages(col,new MergeScanBudget())).docs.length).toBe(601);
    const nested=refs[600].collection("gScaleNested").doc("ref");
    await nested.set({playerId:x.source});
    try {expect((await request("preview",x.target,x.source)).status).toBe(409);}
    finally {await nested.delete();}
    expect((await request("preview",x.target,x.source)).status).toBe(200);
  } finally {
    for(let i=0;i<refs.length;i+=200){const batch=db.batch();for(const ref of refs.slice(i,i+200))batch.delete(ref);await batch.commit();}
  }
}, 120000);

// M04E4E3D real API tests: same isolated demo and legacy mutex.
describe("M04E4E3D individual season archive interoperability",()=>{
  it("M04E4E3D rejects both identities and stale merge confirmation; unrelated archive is allowed",async()=>{
    const {individualSeasonDeletionTombstone}=await import("@/src/services/player/IndividualDeletionTombstone");
    const x=await seed();
    const m=(id:string)=>individualSeasonDeletionTombstone(id,"demo",x.season,randomUUID());
    const unrelated=m("unrelated_"+x.tag);
    const unrelatedRef=db.doc(unrelated.path);
    await unrelatedRef.set(unrelated.after);
    try {
      const p=await request("preview",x.target,x.source);expect(p.status).toBe(200);
      for(const id of [x.source,x.target]){
        const marker=m(id),ref=db.doc(marker.path);
        await ref.set(marker.after);
        try{
          const preview=await request("preview",x.target,x.source);
          expect(preview.status).toBe(409);expect(preview.data.error).toContain("B2");
          const apply=await request("apply",x.target,x.source,p.data.planDigest);
          expect(apply.status).toBe(409);expect(apply.data.error).toContain("B2");
          expect((await db.doc(`players/${x.source}`).get()).exists).toBe(true);
          expect((await db.doc(`seasonPlayers/${x.roster}`).get()).get("playerId")).toBe(x.source);
          expect((await ref.get()).data()).toEqual(marker.after);
          expect((await db.doc("playerMergeLocks/global").get()).exists).toBe(false);
        }finally{await ref.delete();}
      }
      const refreshed=await request("preview",x.target,x.source);expect(refreshed.status).toBe(200);
      const applied=await request("apply",x.target,x.source,refreshed.data.planDigest);expect(applied.status).toBe(200);
      expect((await unrelatedRef.get()).data()).toEqual(unrelated.after);
    }finally{await unrelatedRef.delete();}
  });
  it("M04E4E3D blocks malformed markers without changing either profile",async()=>{
    const x=await seed(),ref=db.doc("individualPlayerSeasonTombstones/malformed_"+x.tag);
    await ref.set({broken:true});
    try{
      const p=await request("preview",x.target,x.source);expect(p.status).toBe(409);expect(p.data.error).toContain("incoerente");
      expect((await db.doc(`players/${x.source}`).get()).exists).toBe(true);
    }finally{await ref.delete();}
  });
  it("M04E4E3D blocks old merge restoration for either archived identity, then allows exact restore",async()=>{
    const {individualSeasonDeletionTombstone,individualDeletionTombstone}=await import("@/src/services/player/IndividualDeletionTombstone");
    const x=await mergedForRestore();
    const p=await restore("restore-preview",x.auditId);expect(p.status).toBe(200);
    for(const id of [x.source,x.target]){
      const marker=individualSeasonDeletionTombstone(id,"demo",x.season,randomUUID()),ref=db.doc(marker.path);
      await ref.set(marker.after);
      try{
        const q=await restore("restore-preview",x.auditId);expect(q.status).toBe(409);expect(q.data.error).toContain("B2");
        const r=await restore("restore-apply",x.auditId,p.data.restoreDigest);expect(r.status).toBe(409);expect(r.data.error).toContain("B2");
        expect((await db.doc(`players/${x.source}`).get()).exists).toBe(false);
        expect((await db.doc(`playerMergeAudits/${x.auditId}`).get()).get("status")).toBe("completed");
        expect((await ref.get()).data()).toEqual(marker.after);
      }finally{await ref.delete();}
    }
    const global=individualDeletionTombstone(x.target,"demo",randomUUID()),globalRef=db.doc(global.path);
    await globalRef.set(global.after);
    try{
      const q=await restore("restore-preview",x.auditId);expect(q.status).toBe(409);expect(q.data.error).toContain("principale");
      expect((await globalRef.get()).data()).toEqual(global.after);
    }finally{await globalRef.delete();}
    const fresh=await restore("restore-preview",x.auditId);expect(fresh.status).toBe(200);
    const r=await restore("restore-apply",x.auditId,fresh.data.restoreDigest);expect(r.status).toBe(200);
    expect((await db.doc(`players/${x.source}`).get()).exists).toBe(true);
    expect((await db.doc(`playerMergeAudits/${x.auditId}`).get()).get("status")).toBe("restored");
  });
});
