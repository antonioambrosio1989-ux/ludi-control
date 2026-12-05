import { afterAll, beforeAll, expect, it } from "vitest";
import { initializeApp, deleteApp, type App } from "firebase-admin/app";
import { getFirestore, type Firestore, type DocumentData } from "firebase-admin/firestore";
import { discoverPlayerMergeCollections, mergeRestoreQueries, MergeScanBudget, MergeReadMetrics, scanMergePages } from "@/src/services/player/playerMergeCollectionInventory";
import { lookupShadowReferences, prepareShadowIndex, stageShadowIndex, readShadowRevision, SHADOW_ROWS, SHADOW_REVISION_PATH } from "@/src/services/player/playerMergeShadowIndex";

const project = "demo-ludi-player-merge-v3";
let app: App;
let db: Firestore;
beforeAll(async () => {
  const local = /^127\.0\.0\.1:\d+$/;
  if (process.env.NODE_ENV !== "test" || process.env.GCLOUD_PROJECT !== project ||
      process.env.GOOGLE_CLOUD_PROJECT !== project || process.env.FIREBASE_ADMIN_PROJECT_ID !== project ||
      !local.test(process.env.FIRESTORE_EMULATOR_HOST ?? "") || !local.test(process.env.FIREBASE_AUTH_EMULATOR_HOST ?? "") ||
      process.env.LUDI_PLAYER_MERGE_ENABLED !== "true" || process.env.LUDI_PLAYER_MERGE_V3_DEMO !== "true" ||
      process.env.LUDI_PLAYER_MERGE_V3_I5_DEMO !== "true") throw new Error("SOLO EMULATORI DEMO");
  app = initializeApp({projectId: project}, "macro4-shadow-equivalence");
  db = getFirestore(app, "default");
  expect(Reflect.get(db, "projectId")).toBe(project);
  expect(await db.listCollections()).toHaveLength(0);
});
afterAll(async () => {
  if (db) await db.terminate();
  if (app) await deleteApp(app);
});
// Independent oracle limited to the JSON fixtures used below, not the full merge engine.
function hasIdentity(value: unknown, id: string): boolean {
  if (typeof value === "string") return value === id;
  if (Array.isArray(value)) return value.some(item => hasIdentity(item, id));
  if (value && typeof value === "object") return Object.entries(value).some(([key, child]) => key === id || hasIdentity(child, id));
  return false;
}
async function referencePaths(id: string) {
  const metrics = new MergeReadMetrics();
  const {roots, nestedGroups} = await discoverPlayerMergeCollections(db, metrics);
  const budget = new MergeScanBudget(metrics);
  const paths = new Set<string>();
  for (const query of mergeRestoreQueries(db, roots, nestedGroups)) {
    for await (const page of scanMergePages(query, budget)) for (const doc of page) {
      const path = doc.ref.path;
      if (path.split("/")[0] === SHADOW_ROWS || path.split("/")[0] === SHADOW_REVISION_PATH.split("/")[0]) continue;
      if (path.split("/").some(part => part.includes(id)) || hasIdentity(doc.data(), id)) paths.add(path);
    }
  }
  return [...paths].sort();
}
async function writeIndexed(changes: {path: string; after: DocumentData | null}[]) {
  await db.runTransaction(async tx => {
    const context = await prepareShadowIndex(db, tx);
    expect(context).not.toBeNull();
    stageShadowIndex(db, tx, context, changes);
    for (const change of changes) {
      if (change.after === null) tx.delete(db.doc(change.path));
      else tx.set(db.doc(change.path), change.after);
    }
  });
}
it("agrees with recursive discovery for instrumented JSON and a missing ancestor", async () => {
  const id = "macro4_equivalence_player";
  const changes = [
    {path: "finalStagePlayers/equiv", after: {playerId: id}},
    {path: "officialCommunications/equiv", after: {players: [{playerId: id}]}},
    {path: "finalStageOfficialCommunications/equiv", after: {nested: {[id]: true}}},
    {path: `matchReports/missing/versions/version_${id}`, after: {demo: true}},
    {path: "matchReports/prefix_only", after: {playerId: `${id}_other`}}
  ];
  await writeIndexed(changes);
  const result = await lookupShadowReferences(db, id);
  expect(result).toMatchObject({coverage: "partial", authorization: false});
  expect(result.paths).toEqual(await referencePaths(id));
  expect(result.paths).toHaveLength(4);
  await writeIndexed([{path: changes[0].path, after: null}]);
  expect((await lookupShadowReferences(db, id)).paths).toEqual(await referencePaths(id));
});
it("does not certify an unindexed bypass write", async () => {
  const id = "macro4_bypass_player";
  const path = "seasonPlayers/bypass";
  await db.doc(path).set({playerId: id});
  const result = await lookupShadowReferences(db, id);
  expect(result).toMatchObject({paths: [], coverage: "partial", authorization: false});
  expect(await referencePaths(id)).toEqual([path]);
});
it("rejects stale rows after a bypass mutation", async () => {
  const id = "macro4_stale_player";
  const path = "matchReports/stale";
  await writeIndexed([{path, after: {playerId: id, goals: 1}}]);
  await db.doc(path).update({goals: 2});
  await expect(lookupShadowReferences(db, id)).rejects.toThrow("SHADOW_INDEX_DRIFT");
});
it("rejects an oversized transaction without source writes or revision changes", async () => {
  const before = await readShadowRevision(db);
  const changes = Array.from({length: 151}, (_, i) => ({path: `officialCommunications/macro4_limit_${i}`, after: {playerId: "macro4_limit_player"}}));
  await expect(writeIndexed(changes)).rejects.toThrow("SHADOW_CHANGE_LIMIT");
  expect(await readShadowRevision(db)).toBe(before);
  expect((await db.doc(changes[0].path).get()).exists).toBe(false);
  expect((await lookupShadowReferences(db, "macro4_limit_player")).paths).toEqual([]);
});
