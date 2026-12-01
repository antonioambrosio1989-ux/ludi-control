import { randomUUID } from "node:crypto";
import { FieldValue, type Firestore } from "firebase-admin/firestore";

export const HISTORICAL_ARCHIVE_LOCK_PATH = "historicalArchiveLocks/global";
export const HISTORICAL_ARCHIVE_ACTIONS = ["import", "replace", "delete", "rename"] as const;
export type HistoricalArchiveAction = (typeof HISTORICAL_ARCHIVE_ACTIONS)[number];

// No timeout or automatic takeover: a disconnected browser can resume writes.
export async function acquireHistoricalArchiveLock(db: Firestore, uid: string, action: HistoricalArchiveAction): Promise<string> {
  const token = randomUUID();
  const ref = db.doc(HISTORICAL_ARCHIVE_LOCK_PATH);
  await db.runTransaction(async tx => {
    const [archive, merge] = await Promise.all([tx.get(ref), tx.get(db.doc("playerMergeLocks/global"))]);
    if (archive.exists) throw new Error("ARCHIVE_BUSY");
    if (merge.exists) throw new Error("PLAYER_MERGE_BUSY");
    tx.create(ref, { token, uid, action, acquiredAt: FieldValue.serverTimestamp() });
  });
  return token;
}

export async function releaseHistoricalArchiveLock(db: Firestore, uid: string, token: string): Promise<void> {
  const ref = db.doc(HISTORICAL_ARCHIVE_LOCK_PATH);
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.get("uid") !== uid || snap.get("token") !== token)
      throw new Error("ARCHIVE_LOCK_NOT_OWNED");
    tx.delete(ref);
  });
}
