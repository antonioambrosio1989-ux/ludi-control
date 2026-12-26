import type { Firestore, Transaction } from "firebase-admin/firestore";
import { assertIndividualSeasonReferencesAvailable, individualSeasonTombstonePath } from "./IndividualDeletionTombstone";

export const SEASON_ARCHIVED_CODE = "INDIVIDUAL_SEASON_ARCHIVED";
export const SEASON_ARCHIVED_MESSAGE = "Giocatore archiviato in questa stagione. Ripristinarlo dal registro di archiviazione prima di modificarne l'iscrizione.";

/** Read the marker (including a missing document) inside the SAME transaction
 * that will alter membership. Never ignore a failed read or a malformed marker. */
export async function assertSeasonPlayerWritesAvailable(
  db: Firestore, tx: Transaction, seasonId: string, playerIds: readonly string[]
): Promise<void> {
  const paths = [...new Set(playerIds)].map(id => individualSeasonTombstonePath(seasonId, id));
  const snapshots = paths.length ? await tx.getAll(...paths.map(path => db.doc(path))) : [];
  const states = new Map(snapshots.map(snapshot => [snapshot.ref.path, snapshot.exists]));
  await assertIndividualSeasonReferencesAvailable(async path => {
    const exists = states.get(path);
    if (typeof exists !== "boolean") throw new Error("INDIVIDUAL_SEASON_GUARD_READ");
    return exists;
  }, seasonId, playerIds);
}
