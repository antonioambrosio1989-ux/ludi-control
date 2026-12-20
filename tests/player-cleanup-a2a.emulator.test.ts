import { afterAll, beforeAll, expect, test } from "vitest";
import { initializeApp, deleteApp, type App } from "firebase-admin/app";
import { getFirestore, Timestamp, type Firestore } from "firebase-admin/firestore";
import { randomUUID } from "node:crypto";
import { acquireFinalLock, releaseFinalLock, requireFinalLock, assertFinalContext } from "../src/server/player/PlayerCleanupMaintenanceGate";
import { acquirePlayerMergeLock, releasePlayerMergeLock } from "../src/services/player/playerMergeLock";
import { assertPlayerMergeUnlocked } from "../src/services/player/playerMergeWriteGuard";
import { assertGameWriteUnlocked, withGameOperationWrite } from "../src/server/games/PlayerMergeGameWriteGuard";
import { acquirePlayerWriteLease, releasePlayerWriteLease, PLAYER_WRITE_MUTEX, PLAYER_WRITE_LEASES } from "../src/server/player/PlayerWriteCoordination";

const ctx = {mode: "demo" as const};
const digest = "a".repeat(64);
const project = "demo-ludi-player-merge-v3";
let app: App;
let db: Firestore;
beforeAll(async () => {
  if (process.env.GCLOUD_PROJECT !== project ||
      process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:8188" ||
      process.env.FIREBASE_AUTH_EMULATOR_HOST !== "127.0.0.1:9198" ||
      process.env.LUDI_CLEANUP_FINAL_DEMO !== "1" ||
      process.env.LUDI_PLAYER_MERGE_ENABLED !== "true" ||
      process.env.LUDI_PLAYER_MERGE_V3_DEMO !== "true" ||
      process.env.NODE_ENV !== "test") throw Error("A2A DEMO ONLY");
  app = initializeApp({projectId: project}, "cleanup-a2a");
  db = getFirestore(app, "default");
  expect(await db.listCollections()).toHaveLength(0);
});
afterAll(async () => { if (db) await db.terminate(); if (app) await deleteApp(app); });
const exclusive = () => acquireFinalLock(db, ctx, "archive", digest);

test("production remains denied and exclusive lock rejects game/roster writes and merge", async () => {
  expect(() => assertFinalContext(db, {mode:"production"})).toThrow();
  const token = await exclusive();
  try {
    await expect(releaseFinalLock(db,ctx,randomUUID())).rejects.toThrow();
    await expect(db.runTransaction(tx => requireFinalLock(db,ctx,tx,token,"restore",digest))).rejects.toThrow();
    await expect(acquirePlayerMergeLock(db,"apply")).rejects.toThrow();
    await expect(acquirePlayerWriteLease(db,"lineup-webhook")).rejects.toThrow("PLAYER_MERGE_BUSY");
    let called = false;
    await expect(withGameOperationWrite(db,"quiz-rollover",async()=>{ called=true; })).rejects.toThrow("PLAYER_MERGE_BUSY");
    expect(called).toBe(false);
    for (const guard of [assertPlayerMergeUnlocked, assertGameWriteUnlocked]) {
      await expect(db.runTransaction(async tx => {
        await guard(db,tx);
        tx.create(db.doc("a2aAssertions/blocked"),{bad:true});
      })).rejects.toThrow("PLAYER_MERGE_BUSY");
    }
    expect((await db.doc("a2aAssertions/blocked").get()).exists).toBe(false);
  } finally { await releaseFinalLock(db,ctx,token); }
});

test("multiple leases block both exclusive gates; legacy leases never expire automatically", async () => {
  const legacy=db.doc(PLAYER_WRITE_LEASES+"/legacy");
  await legacy.create({ token:"legacy", kind:"media-cleanup", acquiredAt:Timestamp.fromMillis(0), expiresAtMs:1 });
  const a=await acquirePlayerWriteLease(db,"lineup-dispatch");
  const b=await acquirePlayerWriteLease(db,"quiz-rollover");
  try {
    await expect(exclusive()).rejects.toThrow("Automatismi");
    await expect(acquirePlayerMergeLock(db,"apply")).rejects.toThrow("Automatismi");
    await releasePlayerWriteLease(db,a);
    await releasePlayerWriteLease(db,b);
    await expect(exclusive()).rejects.toThrow("Automatismi");
    await expect(releasePlayerWriteLease(db,randomUUID())).rejects.toThrow("AUTOMATION_LOCK_NOT_OWNED");
    expect((await legacy.get()).exists).toBe(true);
  } finally {
    for(const id of [a,b]) if((await db.doc(PLAYER_WRITE_LEASES+"/"+id).get()).exists) await releasePlayerWriteLease(db,id);
    await legacy.delete(); // test fixture only, NOT automated recovery in production.
  }
  const merge=await acquirePlayerMergeLock(db,"apply");
  try { await expect(exclusive()).rejects.toThrow(); }
  finally { await releasePlayerMergeLock(db,merge); }
});

test("real transaction race allows only one winner", async () => {
  for (let i=0;i<5;i++) {
    const [lease,lock]=await Promise.allSettled([acquirePlayerWriteLease(db,"voting-admin"),exclusive()]);
    try {
      expect([lease,lock].filter(r=>r.status==="fulfilled")).toHaveLength(1);
      expect((await db.collection(PLAYER_WRITE_LEASES).get()).size + Number((await db.doc(PLAYER_WRITE_MUTEX).get()).exists)).toBe(1);
    } finally {
      if(lease.status==="fulfilled") await releasePlayerWriteLease(db,lease.value);
      if(lock.status==="fulfilled") await releaseFinalLock(db,ctx,lock.value);
    }
  }
});

test("all historical, publication, quiz and LIVE blockers remain fail-closed", async () => {
  const blockers: [string,Record<string,unknown>][] = [
    ["historicalArchiveLocks/global",{}], ["matchPublicationLocks/a2a",{}],
    ...["pending","running","failed"].map(status=>["matchPublicationJobs/a2a",{status}] as [string,Record<string,unknown>]),
    ["liveCenterState/a2a",{active:true}], ["matches/a2a",{status:"live"}],
    ["finalStageMatches/a2a",{status:"live"}], ["gamesQuizGenerationLocks/a2a",{}],
  ];
  for (const [path,data] of blockers) {
    const ref=db.doc(path);
    await ref.create(data);
    try {
      await expect(exclusive()).rejects.toThrow();
      expect((await db.doc(PLAYER_WRITE_MUTEX).get()).exists).toBe(false);
    } finally { await ref.delete(); }
  }
});

test("normal work failures release; wrong-token lease stays blocked for manual recovery", async () => {
  await expect(withGameOperationWrite(db,"games-reset",async()=>{throw Error("EXPECTED");})).rejects.toThrow("EXPECTED");
  expect((await db.collection(PLAYER_WRITE_LEASES).get()).empty).toBe(true);
  const a=await acquirePlayerWriteLease(db,"quiz-attempt");
  const ref=db.doc(PLAYER_WRITE_LEASES+"/"+a);
  await ref.update({token:"other"});
  try {
    await expect(releasePlayerWriteLease(db,a)).rejects.toThrow("AUTOMATION_LOCK_NOT_OWNED");
    await expect(exclusive()).rejects.toThrow("Automatismi");
  } finally { await ref.delete(); }
  const token=await exclusive();
  await releaseFinalLock(db,ctx,token);
});
