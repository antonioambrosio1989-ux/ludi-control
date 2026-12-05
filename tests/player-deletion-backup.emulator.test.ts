import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { initializeApp, deleteApp, type App } from "firebase-admin/app";
import { getFirestore, Timestamp, GeoPoint, type Firestore } from "firebase-admin/firestore";
import { canApplyMergeInDemo, DEMO_PROJECT } from "../src/services/player/playerMergeSafety";

import { acquirePlayerMergeLock, requirePlayerMergeLock, releasePlayerMergeLock } from "../src/services/player/playerMergeLock";
import { assertPlayerMergeUnlocked } from "../src/services/player/playerMergeWriteGuard";
import { inspectPlayerDeletion } from "../src/services/player/playerDeletionDiagnostic";

// Test-only prototype. No application import or production authorization.
let app: App;
let db: Firestore;
function guard(id: string) {
  if (process.env.GCLOUD_PROJECT !== DEMO_PROJECT || Reflect.get(db, "projectId") !== DEMO_PROJECT ||
      !canApplyMergeInDemo(process.env, DEMO_PROJECT) ||
      !/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST || "") ||
      !/^r44-delete-fixture-[a-z]+$/.test(id)) throw new Error("BACKUP_DEMO_ONLY");
}
function refs(id: string) {
  guard(id);
  const audit = db.doc(`playerDeletionDemoAudits/${id}`);
  return { audit, publicBackup: audit.collection("backups").doc("public"),
    privateBackup: audit.collection("backups").doc("private"),
    player: db.doc(`players/${id}`), profile: db.doc(`playerPrivateProfiles/${id}`),
    tombstone: db.doc(`playerMergeTombstones/${id}`) };
}
async function deleteFixture(id: string, token?: string) {
  const r = refs(id);
  await db.runTransaction(async tx => {
    if (token) await requirePlayerMergeLock(db, tx, token, "delete-demo");
    const [p, q, a, b, c, t] = await Promise.all([r.player, r.profile, r.audit, r.publicBackup, r.privateBackup, r.tombstone].map(ref => tx.get(ref)));
    if (!p.exists || p.get("syntheticDeletionFixture") !== true ||
        (q.exists && q.get("syntheticDeletionFixture") !== true) || a.exists || b.exists || c.exists || t.exists)
      throw new Error("BACKUP_CONFLICT");
    tx.create(r.audit, { version: "demo-delete-v1", status: "completed", playerId: id, privateExisted: q.exists, actor: "synthetic-test", reason: "round-trip-test" });
    tx.create(r.publicBackup, p.data()!);
    if (q.exists) tx.create(r.privateBackup, q.data()!);
    tx.create(r.tombstone, { kind: "demo-delete-v1", playerId: id, auditPath: r.audit.path });
    tx.delete(r.player);
    if (q.exists) tx.delete(r.profile);
  });
}
async function restoreFixture(id: string, token?: string) {
  const r = refs(id);
  await db.runTransaction(async tx => {
    if (token) await requirePlayerMergeLock(db, tx, token, "restore-delete-demo");
    const [p, q, a, b, c, t] = await Promise.all([r.player, r.profile, r.audit, r.publicBackup, r.privateBackup, r.tombstone].map(ref => tx.get(ref)));
    const stamp = a.createTime;
    if (p.exists || q.exists || !stamp || !a.updateTime?.isEqual(stamp) ||
        a.get("version") !== "demo-delete-v1" || a.get("status") !== "completed" || a.get("playerId") !== id ||
        typeof a.get("privateExisted") !== "boolean" || !b.exists || c.exists !== a.get("privateExisted") ||
        !b.createTime?.isEqual(stamp) || !b.updateTime?.isEqual(stamp) ||
        (c.exists && (!c.createTime?.isEqual(stamp) || !c.updateTime?.isEqual(stamp))) ||
        !t.exists || !t.createTime?.isEqual(stamp) || !t.updateTime?.isEqual(stamp) ||
        t.get("kind") !== "demo-delete-v1" || t.get("playerId") !== id || t.get("auditPath") !== r.audit.path ||
        b.get("syntheticDeletionFixture") !== true || (c.exists && c.get("syntheticDeletionFixture") !== true))
      throw new Error("RESTORE_CONFLICT");
    tx.create(r.player, b.data()!);
    if (c.exists) tx.create(r.profile, c.data()!);
    tx.delete(r.tombstone);
    tx.update(r.audit, { status: "restored" });
  });
}
beforeAll(async () => {
  if (process.env.GCLOUD_PROJECT !== DEMO_PROJECT || !canApplyMergeInDemo(process.env, DEMO_PROJECT) ||
      !/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST || "")) throw new Error("SOLO EMULATORI DEMO");
  app = initializeApp({ projectId: DEMO_PROJECT }, "deletion-backup-r44");
  db = getFirestore(app, "default");
  guard("r44-delete-fixture-setup");
  expect(await db.listCollections()).toHaveLength(0);
});
afterAll(async () => { if (db) await db.terminate(); if (app) await deleteApp(app); });
async function seed(id: string, privateExists = true) {
  const r = refs(id);
  const data = { syntheticDeletionFixture: true, firstName: "Synthetic", nested: { n: 1, a: [true, null, "x"] }, timestamp: Timestamp.fromMillis(123456), point: new GeoPoint(1, 2), bytes: Buffer.from("demo") };
  const batch = db.batch();
  batch.create(r.player, data);
  if (privateExists) batch.create(r.profile, { syntheticDeletionFixture: true, birthYear: 1990 });
  await batch.commit();
  return r;
}
describe("R4.4D test-only deletion backup", () => {
  it("round trips public and private documents with original IDs and retains backup", async () => {
    const id = "r44-delete-fixture-roundtrip";
    const r = await seed(id);
    const p = (await r.player.get()).data(); const q = (await r.profile.get()).data();
    await deleteFixture(id);
    expect((await r.player.get()).exists).toBe(false);
    expect((await r.profile.get()).exists).toBe(false);
    expect((await r.publicBackup.get()).data()).toEqual(p);
    expect((await r.privateBackup.get()).data()).toEqual(q);
    expect((await r.tombstone.get()).exists).toBe(true);
    await restoreFixture(id);
    expect((await r.player.get()).data()).toEqual(p);
    expect((await r.profile.get()).data()).toEqual(q);
    expect((await r.tombstone.get()).exists).toBe(false);
    expect((await r.audit.get()).get("status")).toBe("restored");
    expect((await r.publicBackup.get()).data()).toEqual(p);
    await expect(restoreFixture(id)).rejects.toThrow("RESTORE_CONFLICT");
  });
  it("preserves absence of optional private profile", async () => {
    const id = "r44-delete-fixture-optional"; const r = await seed(id, false);
    await deleteFixture(id); await restoreFixture(id);
    expect((await r.player.get()).exists).toBe(true);
    expect((await r.profile.get()).exists).toBe(false);
    expect((await r.privateBackup.get()).exists).toBe(false);
  });
  it("rejects deletion with existing tombstone without partial backup", async () => {
    const id = "r44-delete-fixture-blocked"; const r = await seed(id);
    await r.tombstone.create({ kind: "other" });
    await expect(deleteFixture(id)).rejects.toThrow("BACKUP_CONFLICT");
    expect((await r.player.get()).exists).toBe(true);
    expect((await r.profile.get()).exists).toBe(true);
    expect((await r.audit.get()).exists).toBe(false);
    expect((await r.publicBackup.get()).exists).toBe(false);
  });
  it("rejects restore when original ID is occupied", async () => {
    const id = "r44-delete-fixture-occupied"; const r = await seed(id);
    await deleteFixture(id); await r.player.create({ other: true });
    await expect(restoreFixture(id)).rejects.toThrow("RESTORE_CONFLICT");
    expect((await r.player.get()).data()).toEqual({ other: true });
    expect((await r.profile.get()).exists).toBe(false);
    expect((await r.tombstone.get()).exists).toBe(true);
  });
  it("rejects restore when backup is modified", async () => {
    const id = "r44-delete-fixture-tampered"; const r = await seed(id);
    await deleteFixture(id); await r.publicBackup.update({ firstName: "Changed" });
    await expect(restoreFixture(id)).rejects.toThrow("RESTORE_CONFLICT");
    expect((await r.player.get()).exists).toBe(false);
    expect((await r.profile.get()).exists).toBe(false);
    expect((await r.audit.get()).get("status")).toBe("completed");
  });
  it("rejects restore with missing private backup", async () => {
    const id = "r44-delete-fixture-incomplete"; const r = await seed(id);
    await deleteFixture(id); await r.privateBackup.delete();
    await expect(restoreFixture(id)).rejects.toThrow("RESTORE_CONFLICT");
    expect((await r.player.get()).exists).toBe(false);
    expect((await r.tombstone.get()).exists).toBe(true);
  });
  it("rejects non-fixture identities before access", async () => {
    await expect(deleteFixture("real-player")).rejects.toThrow("BACKUP_DEMO_ONLY");
    await expect(restoreFixture("real-player")).rejects.toThrow("BACKUP_DEMO_ONLY");
  });
});

// Only synthetic fixtures; the diagnostic is not an authorization for real data.
async function lockedDelete(id: string) {
  guard(id);
  const token = await acquirePlayerMergeLock(db, "delete-demo");
  try {
    const result = await inspectPlayerDeletion(db, id);
    if (!result.playerExists || result.referenceCount !== 0) throw new Error("DEMO_REFERENCES_PRESENT");
    await deleteFixture(id, token);
  } finally { await releasePlayerMergeLock(db, token); }
}
async function lockedRestore(id: string) {
  guard(id);
  const token = await acquirePlayerMergeLock(db, "restore-delete-demo");
  try { await restoreFixture(id, token); }
  finally { await releasePlayerMergeLock(db, token); }
}
describe("R4.4D shared mutex synthetic deletion", () => {
  it("round trips through shared lock and releases it", async () => {
    const id = "r44-delete-fixture-locked";
    const r = await seed(id);
    const original = (await r.player.get()).data();
    await lockedDelete(id);
    expect((await r.player.get()).exists).toBe(false);
    await lockedRestore(id);
    expect((await r.player.get()).data()).toEqual(original);
    expect((await db.doc("playerMergeLocks/global").get()).exists).toBe(false);
  });
  it("rejects inactive references before backing up and releases the lock", async () => {
    const id = "r44-delete-fixture-referenced";
    const r = await seed(id);
    const ref = db.doc("seasonPlayers/macro-three-inactive");
    await ref.create({playerId: id, status: "inactive"});
    try {
      await expect(lockedDelete(id)).rejects.toThrow("DEMO_REFERENCES_PRESENT");
      expect((await r.player.get()).exists).toBe(true);
      expect((await r.audit.get()).exists).toBe(false);
      expect((await db.doc("playerMergeLocks/global").get()).exists).toBe(false);
    } finally { await ref.delete(); }
  });
  it("blocks deletion while merge holds the mutex", async () => {
    const id = "r44-delete-fixture-mergebusy";
    const r = await seed(id);
    const token = await acquirePlayerMergeLock(db, "apply");
    try {
      await expect(lockedDelete(id)).rejects.toThrow();
      expect((await r.player.get()).exists).toBe(true);
      expect((await r.audit.get()).exists).toBe(false);
    } finally { await releasePlayerMergeLock(db, token); }
  });
  it("blocks merge, restore and guarded writers while deletion owns the mutex", async () => {
    const token = await acquirePlayerMergeLock(db, "delete-demo");
    const ref = db.doc("seasonPlayers/macro-three-writer");
    try {
      await expect(acquirePlayerMergeLock(db, "apply")).rejects.toThrow();
      await expect(acquirePlayerMergeLock(db, "restore-apply")).rejects.toThrow();
      await expect(db.runTransaction(async tx => {
        await assertPlayerMergeUnlocked(db, tx);
        tx.create(ref, {synthetic: true});
      })).rejects.toThrow("PLAYER_MERGE_BUSY");
      expect((await ref.get()).exists).toBe(false);
      await expect(releasePlayerMergeLock(db, "wrong-token")).rejects.toThrow();
      expect((await db.doc("playerMergeLocks/global").get()).get("token")).toBe(token);
    } finally { await releasePlayerMergeLock(db, token); }
  });
  it("serializes simultaneous lock acquisitions", async () => {
    const results = await Promise.allSettled([
      acquirePlayerMergeLock(db, "delete-demo"), acquirePlayerMergeLock(db, "restore-apply")
    ]);
    const winners = results.filter((r): r is PromiseFulfilledResult<string> => r.status === "fulfilled");
    try { expect(winners).toHaveLength(1); }
    finally { for (const winner of winners) await releasePlayerMergeLock(db, winner.value); }
  });
});
