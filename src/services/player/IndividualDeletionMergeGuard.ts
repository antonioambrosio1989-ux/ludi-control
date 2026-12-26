import type { Firestore, Transaction } from "firebase-admin/firestore";
import type { MergeReadMetrics } from "./playerMergeCollectionInventory";
import { INDIVIDUAL_SEASON_TOMBSTONE_ROOT, isIndividualSeasonDeletionTombstone } from "./IndividualDeletionTombstone";

// M04E4E3D: merge rewrites all seasons of both identities. An active B2
// marker must not be rekeyed, lost, or silently bypassed by legacy restoration.
// Scan the small registry without filtering by playerId: a malformed document
// missing that field must not evade the check. Never truncate and continue.
export const INDIVIDUAL_MERGE_MARKER_LIMIT = 1000;
const validId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,180}$/.test(id);

export async function assertIndividualMergeAvailable(
  db: Firestore,
  ids: readonly string[],
  tx?: Transaction,
  metrics?: MergeReadMetrics
): Promise<void> {
  if (ids.length !== 2 || !ids.every(validId) || ids[0] === ids[1]) {
    throw new Error("Identita unione non valida.");
  }
  metrics?.checkDeadline();
  const query = db.collection(INDIVIDUAL_SEASON_TOMBSTONE_ROOT).limit(INDIVIDUAL_MERGE_MARKER_LIMIT + 1);
  if (metrics) metrics.queryPages++;
  const snapshot = tx ? await tx.get(query) : await query.get();
  if (metrics) metrics.documentsScanned += snapshot.size;
  metrics?.checkDeadline();
  if (snapshot.size > INDIVIDUAL_MERGE_MARKER_LIMIT || snapshot.docs.length !== snapshot.size) {
    throw new Error("Registro archiviazioni stagionali oltre il limite di verifica unione. Revisione necessaria.");
  }
  for (const doc of snapshot.docs) {
    const data = doc.data();
    if (!isIndividualSeasonDeletionTombstone(doc.ref.path, data)) {
      throw new Error("Registro archiviazioni stagionali incoerente. Unione e ripristino bloccati.");
    }
    if (ids.includes(data.playerId)) {
      throw new Error("Profilo archiviato in una stagione (B2): ripristinarlo dal registro individuale prima di unire o ripristinare profili.");
    }
  }
}
