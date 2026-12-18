import type { Firestore, Query } from "firebase-admin/firestore";
import type { AuditInventory, AuditRow } from "../../services/player/PlayerCleanupReadModel";

/** All operations here are explicit reads. Stop, rather than silently truncating. */
export async function readPlayerCleanupInventory(
  db: Firestore,
  collections: readonly string[],
  maxDocuments = 35_000,
): Promise<{ inventory: AuditInventory; documentsRead: number }> {
  if (!Number.isSafeInteger(maxDocuments) || maxDocuments < 1 || maxDocuments > 100_000)
    throw new Error("AUDIT_READ_BUDGET_INVALID");
  const inventory: AuditInventory = {};
  let documentsRead = 0;
  async function read(query: Query, label: string, versionPaths = false): Promise<AuditRow[]> {
    const remaining = maxDocuments - documentsRead;
    if (remaining <= 0) throw new Error("AUDIT_READ_BUDGET_EXCEEDED:" + label);
    const snap = await query.limit(remaining + 1).get();
    documentsRead += snap.size;
    if (documentsRead > maxDocuments) throw new Error("AUDIT_READ_BUDGET_EXCEEDED:" + label);
    return snap.docs.filter(d => !versionPaths || /^(matchReports|finalStageMatchReports)\/[^/]+\/versions\/[^/]+$/.test(d.ref.path))
      .map(d => ({ id: versionPaths ? d.ref.path : d.id, data: d.data() }));
  }
  for (const name of collections) {
    // Never read unnecessary private player fields.
    const collection = db.collection(name);
    inventory[name] = await read(name === "playerPrivateProfiles" ? collection.select("birthYear") : collection, name);
  }
  inventory.reportVersions = await read(db.collectionGroup("versions").select("matchId","seasonId","data"),"reportVersions",true);
  return { inventory, documentsRead };
}
