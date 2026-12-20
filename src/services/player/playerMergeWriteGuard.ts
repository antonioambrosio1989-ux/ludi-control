import { assertPlayerWriteUnlocked } from "../../server/player/PlayerWriteCoordination";
import type { Firestore, Transaction } from "firebase-admin/firestore";

// Read inside the same transaction, before any write. Admin SDK bypasses rules.
export const PLAYER_MERGE_BUSY = "PLAYER_MERGE_BUSY";
export const PLAYER_MERGE_MISSING = "PLAYER_MERGE_MISSING";
export async function assertPlayerMergeUnlocked(db: Firestore, tx: Transaction): Promise<void> {
  await assertPlayerWriteUnlocked(db, tx);
}
export async function assertExistingRosterPlayers(db: Firestore, tx: Transaction, ids: string[]): Promise<void> {
  const refs = [...new Set(ids)].map(id => db.doc(`players/${id}`));
  if (refs.length === 0) return;
  const profiles = await tx.getAll(...refs);
  if (profiles.some(profile => !profile.exists)) throw new Error(PLAYER_MERGE_MISSING);
  const tombstones = await tx.getAll(...refs.map(ref => db.doc(`playerMergeTombstones/${ref.id}`)));
  if (tombstones.some(tombstone => tombstone.exists)) throw new Error(PLAYER_MERGE_MISSING);
}
