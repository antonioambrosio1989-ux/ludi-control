import { randomUUID } from "node:crypto";
import { FieldValue, type Firestore, type Transaction } from "firebase-admin/firestore";

// A2A: identical wire contract in Control, public OS and Cloud Functions.
// Existing lock paths and document shape are preserved for mixed deployments.
export const PLAYER_WRITE_MUTEX = "playerMergeLocks/global";
export const PLAYER_WRITE_LEASES = "playerMergeAutomationLocks";

export class PlayerWriteBusyError extends Error {
  constructor() { super("PLAYER_MERGE_BUSY"); }
}

// Must be the transaction that performs the protected writes, before any write.
export async function assertPlayerWriteUnlocked(db: Firestore, tx: Transaction): Promise<void> {
  if ((await tx.get(db.doc(PLAYER_WRITE_MUTEX))).exists) throw new PlayerWriteBusyError();
}

// A lease must be acquired BEFORE any read that informs later writes.
// Never expire automatically: a suspended or crashed process is not proof of completion.
export async function acquirePlayerWriteLease(db: Firestore, kind: string): Promise<string> {
  const token = randomUUID();
  const ref = db.collection(PLAYER_WRITE_LEASES).doc(token);
  await db.runTransaction(async tx => {
    await assertPlayerWriteUnlocked(db, tx);
    tx.create(ref, { token, kind, acquiredAt: FieldValue.serverTimestamp() });
  });
  return token;
}

export async function releasePlayerWriteLease(db: Firestore, token: string): Promise<void> {
  const ref = db.collection(PLAYER_WRITE_LEASES).doc(token);
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.get("token") !== token) throw new Error("AUTOMATION_LOCK_NOT_OWNED");
    tx.delete(ref);
  });
}

// Work must await ALL writes and side effects. A normal rejection is not a
// rollback; a caller with uncertain/outstanding work must use explicit acquire/release.
export async function withPlayerWriteLease<T>(db: Firestore, kind: string, work: () => Promise<T>): Promise<T> {
  const token = await acquirePlayerWriteLease(db, kind);
  try { return await work(); }
  finally { await releasePlayerWriteLease(db, token); }
}

// Read every blocker within the same transaction that creates the mutex.
// This function does not authorize or acquire the mutex on its own.
export async function assertExclusivePlayerWriteAvailable(db: Firestore, tx: Transaction): Promise<void> {
  if ((await tx.get(db.doc(PLAYER_WRITE_MUTEX))).exists)
    throw new Error("Unione o ripristino gia in corso: riprovare dopo la conclusione.");
  if ((await tx.get(db.doc("historicalArchiveLocks/global"))).exists)
    throw new Error("Archivio storico in corso o da verificare: unione e ripristino bloccati.");
  const [lease, unfinishedJob, liveLock, regularLive, finalLive, automation, quiz] = await Promise.all([
    tx.get(db.collection("matchPublicationLocks").limit(1)),
    tx.get(db.collection("matchPublicationJobs").where("status", "in", ["pending", "running", "failed"]).limit(1)),
    tx.get(db.collection("liveCenterState").where("active", "==", true).limit(1)),
    tx.get(db.collection("matches").where("status", "==", "live").limit(1)),
    tx.get(db.collection("finalStageMatches").where("status", "==", "live").limit(1)),
    tx.get(db.collection(PLAYER_WRITE_LEASES).limit(1)),
    tx.get(db.collection("gamesQuizGenerationLocks").limit(1)),
  ]);
  if (!automation.empty || !quiz.empty)
    throw new Error("Automatismi in corso o da verificare: unione e ripristino bloccati.");
  if (!lease.empty || !unfinishedJob.empty)
    throw new Error("Elaborazioni tabellini non concluse: completare o verificare le elaborazioni prima dell'unione o del ripristino.");
  if (!liveLock.empty || !regularLive.empty || !finalLive.empty)
    throw new Error("Partita LIVE in corso: terminare il live prima dell'unione o del ripristino.");
}
