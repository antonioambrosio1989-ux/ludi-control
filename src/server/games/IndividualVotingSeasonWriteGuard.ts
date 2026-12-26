import type { Firestore, Transaction } from "firebase-admin/firestore";
import { assertIndividualSeasonReferencesAvailable, individualSeasonTombstonePath } from "../../services/player/IndividualDeletionTombstone";

/** Reads missing markers too. Admin callers must hold the existing voting lease;
 * public submissions must pass the transaction that creates the submission. */
export async function assertVotingSeasonReferencesCurrent(
  db: Firestore, reader: Firestore | Transaction, seasonId: string, playerIds: readonly string[]
): Promise<void> {
  const paths = [...new Set(playerIds)].map(id => individualSeasonTombstonePath(seasonId, id));
  const snapshots = paths.length ? await reader.getAll(...paths.map(path => db.doc(path))) : [];
  const states = new Map(snapshots.map(snapshot => [snapshot.ref.path, snapshot.exists]));
  await assertIndividualSeasonReferencesAvailable(async path => {
    const exists = states.get(path);
    if (typeof exists !== "boolean") throw new Error("INDIVIDUAL_SEASON_GUARD_READ");
    return exists;
  }, seasonId, playerIds);
}
