import { PLAYER_WRITE_MUTEX, assertExclusivePlayerWriteAvailable } from "../../server/player/PlayerWriteCoordination";
import { randomUUID } from "node:crypto";
import { FieldValue, type Firestore, type Transaction } from "firebase-admin/firestore";
import { canApplyMergeInDemo } from "./playerMergeSafety";

// Global mutex for merge/restore and synthetic deletion tests only. No automatic expiry: a failed release
// must fail closed until an operator verifies that no operation is running.
type PlayerMergeLockAction = "apply" | "restore-apply" | "delete-demo" | "restore-delete-demo";
export const PLAYER_MERGE_LOCK_PATH = PLAYER_WRITE_MUTEX;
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
    await assertExclusivePlayerWriteAvailable(db, tx);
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
