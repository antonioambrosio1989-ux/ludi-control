import { DocumentReference, GeoPoint, Timestamp, type Firestore } from "firebase-admin/firestore";
import { discoverPlayerMergeCollections, mergeRestoreQueries, MergeReadMetrics, MergeScanBudget, scanMergePages } from "./playerMergeCollectionInventory";
import { canApplyMergeInDemo, DEMO_PROJECT } from "./playerMergeSafety";

// Read-only diagnostic. No deletion, backup, lock acquisition or authorization.
// Namespace discovery and subsequent queries are not a consistent snapshot.
export function hasDeletionReference(value: unknown, playerId: string, depth = 0): boolean {
  if (depth > 100) throw new Error("DELETE_DIAGNOSTIC_DEPTH");
  if (typeof value === "string") return value.includes(playerId);
  if (value === null || typeof value === "number" || typeof value === "boolean") return false;
  if (value instanceof DocumentReference) return value.path.includes(playerId);
  if (value instanceof Timestamp || value instanceof GeoPoint || value instanceof Date || Buffer.isBuffer(value)) return false;
  if (Array.isArray(value)) return value.some(item => hasDeletionReference(item, playerId, depth + 1));
  if (value && typeof value === "object" && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
    return Object.entries(value).some(([key, child]) => key.includes(playerId) || hasDeletionReference(child, playerId, depth + 1));
  }
  throw new Error("DELETE_DIAGNOSTIC_UNSUPPORTED_VALUE");
}

export async function inspectPlayerDeletion(db: Firestore, playerId: string) {
  const local = /^(127\.0\.0\.1|localhost):\d+$/;
  if (Reflect.get(db, "projectId") !== DEMO_PROJECT || process.env.GCLOUD_PROJECT !== DEMO_PROJECT ||
      !canApplyMergeInDemo(process.env, DEMO_PROJECT) || !local.test(process.env.FIREBASE_AUTH_EMULATOR_HOST || "")) {
    throw new Error("DELETE_DIAGNOSTIC_DEMO_ONLY");
  }
  if (!/^[A-Za-z0-9_-]{1,180}$/.test(playerId)) throw new Error("DELETE_DIAGNOSTIC_INVALID_ID");
  const metrics = new MergeReadMetrics();
  const budget = new MergeScanBudget(metrics);
  const { roots, nestedGroups } = await discoverPlayerMergeCollections(db, metrics);
  const seen = new Set<string>();
  const references: string[] = [];
  let playerExists = false;
  let privateProfileExists = false;
  for (const query of mergeRestoreQueries(db, roots, nestedGroups)) {
    for await (const page of scanMergePages(query, budget)) {
      for (const doc of page) {
        const path = doc.ref.path;
        if (seen.has(path)) throw new Error("DELETE_DIAGNOSTIC_DUPLICATE_PATH");
        seen.add(path);
        if (path === `players/${playerId}`) { playerExists = true; continue; }
        if (path === `playerPrivateProfiles/${playerId}`) { privateProfileExists = true; continue; }
        // Registry IDs use base64url(JSON.stringify([seasonId, playerId])).
        const parts = path.split("/");
        let encodedReference = false;
        if (parts[parts.length - 2] === "seasonPlayerKeys" && parts[parts.length - 1].startsWith("sp_")) {
          const encoded = parts[parts.length - 1].slice(3);
          const decoded: unknown = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
          if (!Array.isArray(decoded) || decoded.length !== 2 || decoded.some(v => typeof v !== "string") ||
              Buffer.from(JSON.stringify(decoded), "utf8").toString("base64url") !== encoded) {
            throw new Error("DELETE_DIAGNOSTIC_INVALID_REGISTRY_KEY");
          }
          encodedReference = decoded[1] === playerId;
        }
        if (encodedReference || path.includes(playerId) || hasDeletionReference(doc.data(), playerId)) references.push(path);
      }
    }
  }
  budget.check();
  return { playerExists, privateProfileExists, referenceCount: references.length, references: references.sort(),
    metrics: metrics.summary(), authorization: false as const, exhaustive: false as const,
    reason: "DIAGNOSTIC_ONLY_CONCURRENT_WRITERS_UNVERIFIED" as const };
}
