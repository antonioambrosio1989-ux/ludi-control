import { isDeepStrictEqual } from "node:util";
import type { Firestore, QueryDocumentSnapshot } from "firebase-admin/firestore";
import { discoverPlayerMergeCollections, mergeRestoreQueries, MergeReadMetrics, MergeScanBudget, scanMergePages } from "./playerMergeCollectionInventory";
import { EXPERIMENTAL_COLLECTION_IDS, EXPERIMENTAL_MANIFEST_VERSION } from "./playerMergeExperimentalManifest";

// Diagnostic only. No caller in the merge/restore routes; never authorizes writes.
export type ExperimentalSnapshot = ReadonlyMap<string, unknown>;

export function compareExperimentalSnapshots(reference: ExperimentalSnapshot, candidate: ExperimentalSnapshot) {
  let missing = 0, extra = 0, changed = 0;
  for (const [path, data] of reference) {
    if (!candidate.has(path)) missing++;
    else if (!isDeepStrictEqual(data, candidate.get(path))) changed++;
  }
  for (const path of candidate.keys()) if (!reference.has(path)) extra++;
  return { referenceCount: reference.size, candidateCount: candidate.size, missing, extra, changed,
    equivalent: missing === 0 && extra === 0 && changed === 0, authorization: false as const };
}

function add(snapshot: Map<string, unknown>, doc: QueryDocumentSnapshot) {
  if (snapshot.has(doc.ref.path)) throw new Error("Duplicate document path in experimental inventory");
  snapshot.set(doc.ref.path, doc.data());
}

function assertDemo(db: Firestore) {
  const local = /^(127\.0\.0\.1|localhost):\d+$/;
  if (process.env.GCLOUD_PROJECT !== "demo-ludi-player-merge-v3" ||
      Reflect.get(db, "projectId") !== "demo-ludi-player-merge-v3" ||
      !local.test(process.env.FIRESTORE_EMULATOR_HOST || "") ||
      !local.test(process.env.FIREBASE_AUTH_EMULATOR_HOST || "")) {
    throw new Error("Experimental inventory requires local demo emulators");
  }
}

export async function scanExperimentalKnownGroups(db: Firestore) {
  assertDemo(db);
  const metrics = new MergeReadMetrics(), budget = new MergeScanBudget(metrics);
  const snapshot = new Map<string, unknown>();
  const ids = new Set(EXPERIMENTAL_COLLECTION_IDS);
  budget.check();
  metrics.collectionDiscoveryCalls++;
  const roots = await db.listCollections();
  budget.check();
  if (roots.some(root => !ids.has(root.id))) throw new Error("Unknown root collection; coverage incomplete");
  for (const id of ids) {
    for await (const page of scanMergePages(db.collectionGroup(id), budget)) {
      for (const doc of page) add(snapshot, doc);
    }
  }
  budget.check();
  return { snapshot, metrics: metrics.summary(), manifestVersion: EXPERIMENTAL_MANIFEST_VERSION,
    exhaustive: false as const, authorization: false as const };
}

export async function compareExperimentalInventory(db: Firestore) {
  assertDemo(db);
  const metrics = new MergeReadMetrics(), budget = new MergeScanBudget(metrics);
  const { roots, nestedGroups } = await discoverPlayerMergeCollections(db, metrics);
  const reference = new Map<string, unknown>();
  for (const query of mergeRestoreQueries(db, roots, nestedGroups)) {
    for await (const page of scanMergePages(query, budget)) {
      for (const doc of page) add(reference, doc);
    }
  }
  budget.check();
  const referenceMetrics = metrics.summary();
  const candidate = await scanExperimentalKnownGroups(db);
  // Unknown groups can exist below missing ancestors even if no document is returned.
  const unknownGroups = nestedGroups.filter(id => !EXPERIMENTAL_COLLECTION_IDS.includes(id));
  const comparison = compareExperimentalSnapshots(reference, candidate.snapshot);
  return { ...comparison, equivalent: comparison.equivalent && unknownGroups.length === 0,
    unknownGroups, referenceMetrics, candidateMetrics: candidate.metrics,
    manifestVersion: candidate.manifestVersion, exhaustive: false as const };
}
