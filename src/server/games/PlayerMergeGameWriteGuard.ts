import { assertVotingSeasonReferencesCurrent } from "./IndividualVotingSeasonWriteGuard";
import { assertPlayerWriteUnlocked, withPlayerWriteLease } from "../player/PlayerWriteCoordination";
import { isArchivedMatchPlayerId } from "../../services/match/TemporaryMatchPlayer";
import { type Firestore, type Transaction } from "firebase-admin/firestore";

// Admin SDK bypasses Firestore rules. Read the mutex in the actual transaction.
export async function assertGameWriteUnlocked(db: Firestore, tx: Transaction): Promise<void> {
  await assertPlayerWriteUnlocked(db, tx);
}

// For multi-step game operations: hold an operation lease BEFORE reading
// candidate snapshots, and through all awaited writes (including recursive deletes).
// The V3 merge mutex checks this same collection transactionally. No TTL.
export async function withGameOperationWrite<T>(
  db: Firestore, kind: "voting-admin" | "quiz-rollover" | "quiz-attempt" | "games-reset", work: () => Promise<T>,
): Promise<T> {
  return withPlayerWriteLease(db, kind, work);
}

// Preserve the existing voting entry point and lease kind.
export function withVotingWrite<T>(db: Firestore, work: () => Promise<T>): Promise<T> {
  return withGameOperationWrite(db, "voting-admin", work);
}

// A stale browser may submit a candidate after a merge has completed. Check
// explicit real-player IDs only; fantasy IDs and temporary/historic IDs are not
// converted or rewritten. IDs outside the V3 merge domain cannot have markers.
export function votingMergeableIds(ids: readonly unknown[]): string[] {
  return [...new Set(ids.filter((id): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,180}$/.test(id)))];
}
export async function assertVotingReferencesCurrent(db: Firestore, reader: Firestore | Transaction, ids: readonly unknown[], seasonId?: string): Promise<void> {
  // A converted guest keeps match history only, unlike an ordinary temporary player.
  if (ids.some(id => typeof id === "string" && isArchivedMatchPlayerId(id.trim()))) throw new Error("STALE_VOTING_PLAYER");
  const unique = votingMergeableIds(ids);
  if (unique.length > 500) throw new Error("VOTING_REFERENCE_LIMIT");
  if (!unique.length) return;
  const markers = await reader.getAll(...unique.map(id => db.doc(`playerMergeTombstones/${id}`)));
  if (markers.some(marker => marker.exists)) throw new Error("STALE_VOTING_PLAYER");
  if (seasonId !== undefined) await assertVotingSeasonReferencesCurrent(db, reader, seasonId, unique);
}
