import { randomUUID } from "node:crypto";
import { FieldValue, type Firestore, type Transaction } from "firebase-admin/firestore";
import { canApplyMergeInDemo } from "./playerMergeSafety";

// Global mutex for merge/restore and synthetic deletion tests only. No automatic expiry: a failed release
// must fail closed until an operator verifies that no operation is running.
type PlayerMergeLockAction = "apply" | "restore-apply" | "delete-demo" | "restore-delete-demo";
export const PLAYER_MERGE_LOCK_PATH = "playerMergeLocks/global";
function assertDemo(db: Firestore) {
  const projectId = (db as unknown as {projectId?: unknown}).projectId;
  if (typeof projectId !== "string" || !canApplyMergeInDemo(process.env, projectId))
    throw new Error("Blocco Player Merge consentito solo nel progetto demo.");
}
export async function acquirePlayerMergeLock(db: Firestore, action: PlayerMergeLockAction): Promise<string> {
  assertDemo(db);
  const token = randomUUID();
  const ref = db.doc(PLAYER_MERGE_LOCK_PATH);
  await db.runTransaction(async tx => {
    if ((await tx.get(ref)).exists) throw new Error("Unione o ripristino gia in corso: riprovare dopo la conclusione.");
    if ((await tx.get(db.doc("historicalArchiveLocks/global"))).exists)
      throw new Error("Archivio storico in corso o da verificare: unione e ripristino bloccati.");
    // Fail closed on incomplete publication work (including failed jobs) and
    // outstanding leases, even expired ones: a paused browser may resume.
    // These are transaction reads, not a preflight outside the mutex.
    const [lease, unfinishedJob, liveLock, regularLive, finalLive, automation, quiz] = await Promise.all([
      tx.get(db.collection("matchPublicationLocks").limit(1)),
      tx.get(db.collection("matchPublicationJobs").where("status", "in", ["pending", "running", "failed"]).limit(1)),
      tx.get(db.collection("liveCenterState").where("active", "==", true).limit(1)),
      tx.get(db.collection("matches").where("status", "==", "live").limit(1)),
      tx.get(db.collection("finalStageMatches").where("status", "==", "live").limit(1)),
      tx.get(db.collection("playerMergeAutomationLocks").limit(1)),
      tx.get(db.collection("gamesQuizGenerationLocks").limit(1)),
    ]);
    if (!automation.empty || !quiz.empty)
      throw new Error("Automatismi in corso o da verificare: unione e ripristino bloccati.");
    if (!lease.empty || !unfinishedJob.empty)
      throw new Error("Elaborazioni tabellini non concluse: completare o verificare le elaborazioni prima dell'unione o del ripristino.");
    if (!liveLock.empty || !regularLive.empty || !finalLive.empty)
      throw new Error("Partita LIVE in corso: terminare il live prima dell'unione o del ripristino.");
    tx.create(ref, {token, action, acquiredAt: FieldValue.serverTimestamp()});
  });
  return token;
}
export async function requirePlayerMergeLock(db: Firestore, tx: Transaction, token: string | undefined, action: PlayerMergeLockAction) {
  assertDemo(db);
  const snap = await tx.get(db.doc(PLAYER_MERGE_LOCK_PATH));
  if (!token || !snap.exists || snap.get("token") !== token || snap.get("action") !== action)
    throw new Error("Blocco operativo non posseduto: operazione annullata.");
}
export async function releasePlayerMergeLock(db: Firestore, token: string): Promise<void> {
  assertDemo(db);
  const ref = db.doc(PLAYER_MERGE_LOCK_PATH);
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.get("token") !== token) throw new Error("Blocco operativo non posseduto: rilascio negato.");
    tx.delete(ref);
  });
}
