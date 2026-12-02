import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import type { App } from "firebase-admin/app";
import type { Firestore } from "firebase-admin/firestore";

// Fresh isolated emulator; the real application route and transaction are used.
// Only authentication and Firebase initialization are replaced.
const projectId = "demo-ludi-player-merge-v3";
let db: Firestore;
let app: App;
let mergePost: typeof import("@/app/api/admin/player-merge/route").POST;
let awardsPost: typeof import("@/app/api/admin/matchweek-awards/route").POST;
let shadow: typeof import("@/src/services/player/playerMergeShadowIndex");
vi.mock("server-only", () => ({}));
vi.mock("@/src/lib/requireAdminApi", () => ({requireAdminApi: async (request: Request) => {
  if (request.headers.get("authorization") !== "Bearer demo") throw new Error("FORBIDDEN");
  return {uid: "demo-admin"};
}}));
vi.mock("@/src/lib/firebaseAdmin", () => ({get adminDb() { return db; }}));

beforeAll(async () => {
  if (process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:8188" || process.env.GCLOUD_PROJECT !== projectId)
    throw new Error("EMULATORE DEMO OBBLIGATORIO");
  vi.stubEnv("LUDI_PLAYER_MERGE_ENABLED", "true");
  vi.stubEnv("LUDI_PLAYER_MERGE_V3_DEMO", "true");
  vi.stubEnv("LUDI_PLAYER_MERGE_V3_I5_DEMO", "true");
  const {initializeApp} = await import("firebase-admin/app");
  const {getFirestore} = await import("firebase-admin/firestore");
  app = initializeApp({projectId}, "player-merge-v3-i5-demo");
  db = getFirestore(app, "default");
  mergePost = (await import("@/app/api/admin/player-merge/route")).POST;
  awardsPost = (await import("@/app/api/admin/matchweek-awards/route")).POST;
  shadow = await import("@/src/services/player/playerMergeShadowIndex");
});
afterAll(async () => {
  vi.unstubAllEnvs();
  if (db) await db.terminate();
  if (app) await (await import("firebase-admin/app")).deleteApp(app);
});
async function call(post: typeof mergePost, body: Record<string, unknown>) {
  const response = await post(new Request("http://localhost/api/admin/demo", {
    method: "POST", headers: {"Content-Type": "application/json", Authorization: "Bearer demo"}, body: JSON.stringify(body),
  }) as NextRequest);
  return {status: response.status, data: await response.json()};
}
const registryKey = (season: string, player: string) => "sp_" + Buffer.from(JSON.stringify([season, player])).toString("base64url");

it("I5 actual routes: awards revise index; merge and restore are atomic; bypass references still block", async () => {
  const tag = randomUUID(), target = `t_${tag}`, source = `s_${tag}`, other = `o_${tag}`, season = `season_${tag}`;
  const rosterPath = `seasonPlayers/roster_${tag}`, reportPath = `matchReports/report_${tag}`;
  const awardSeason = `award_${tag}`, awardPath = `matchweekAwards/${awardSeason}-mw1`;
  const profiles = {firstName: "Mario", lastName: "Rossi", competitionId: "demo"};
  await Promise.all([
    db.doc(`players/${target}`).set(profiles), db.doc(`players/${source}`).set(profiles), db.doc(`players/${other}`).set(profiles),
    db.doc(`playerPrivateProfiles/${source}`).set({birthYear: 1990}),
    db.doc(rosterPath).set({seasonId: season, playerId: source, teamId: "team", role: "Portiere", status: "active"}),
    db.doc(`seasonPlayerKeys/${registryKey(season, source)}`).set({seasonId: season, playerId: source, seasonPlayerId: `roster_${tag}`}),
    db.doc(reportPath).set({players: [{playerId: source, goals: 2}]}),
  ]);
  const row = (path: string) => db.collection(shadow.SHADOW_ROWS).doc(shadow.shadowRowId(path));
  const preview = () => call(mergePost, {action: "preview", targetPlayerId: target, sourcePlayerId: source});
  const apply = (planDigest: string) => call(mergePost, {action: "apply", targetPlayerId: target, sourcePlayerId: source, planDigest});
  const restore = (action: string, auditId: string, restoreDigest?: string) => call(mergePost, {action, auditId, restoreDigest, confirmation: "RIPRISTINA"});
  const lineup = {goalkeeperPlayerId: null, defenderPlayerIds: [], forwardPlayerIds: [], outfieldPlayerIds: []};
  const award = () => call(awardsPost, {seasonId: awardSeason, matchweek: 1, suggestedMvpPlayerId: other,
    suggestedLineup: lineup, confirmedLineup: lineup, confirmedTeamOfWeekPlayers: [], status: "draft"});

  // An uninstrumented new document is invisible to the shadow index. The old
  // exhaustive safety scan MUST still detect it; the index cannot authorize.
  const unknown = db.doc(`i5External/missing_${tag}/nested/ref`);
  await unknown.set({playerId: source});
  expect((await shadow.lookupShadowReferences(db, source)).paths).toEqual([]);
  expect((await preview()).status).toBe(409);
  await unknown.delete();
  const first = await preview(); expect(first.status, JSON.stringify(first.data)).toBe(200);
  expect(await shadow.readShadowRevision(db)).toBe(0);
  const a = await award(); expect(a.status, JSON.stringify(a.data)).toBe(200);
  expect(await shadow.readShadowRevision(db)).toBe(1);
  expect((await shadow.lookupShadowReferences(db, other)).paths).toContain(awardPath);
  expect((await apply(first.data.planDigest)).status).toBe(409);
  expect((await db.doc(`players/${source}`).get()).exists).toBe(true);
  expect((await row(rosterPath).get()).exists).toBe(false);
  expect(await shadow.readShadowRevision(db)).toBe(1);

  const fresh = await preview(); expect(fresh.status, JSON.stringify(fresh.data)).toBe(200);
  const result = await apply(fresh.data.planDigest); expect(result.status, JSON.stringify(result.data)).toBe(200);
  expect(await shadow.readShadowRevision(db)).toBe(2);
  expect((await db.doc(`players/${source}`).get()).exists).toBe(false);
  expect((await row(`players/${source}`).get()).exists).toBe(false);
  const indexedTarget = await shadow.lookupShadowReferences(db, target);
  expect(indexedTarget.paths).toEqual(expect.arrayContaining([rosterPath, reportPath, `players/${target}`]));
  expect(indexedTarget.authorization).toBe(false);
  expect(indexedTarget.coverage).toBe("partial");
  expect((await shadow.lookupShadowReferences(db, source)).paths).not.toContain(rosterPath);
  expect((await row(rosterPath).get()).updateTime?.isEqual((await db.doc(rosterPath).get()).updateTime!)).toBe(true);

  // Revision changes from another instrumented writer invalidate a restore plan.
  const rp = await restore("restore-preview", result.data.auditId); expect(rp.status, JSON.stringify(rp.data)).toBe(200);
  const a2 = await award(); expect(a2.status, JSON.stringify(a2.data)).toBe(200);
  expect(await shadow.readShadowRevision(db)).toBe(3);
  expect((await restore("restore-apply", result.data.auditId, rp.data.restoreDigest)).status).toBe(409);
  expect((await db.doc(`players/${source}`).get()).exists).toBe(false);
  const freshRestore = await restore("restore-preview", result.data.auditId); expect(freshRestore.status, JSON.stringify(freshRestore.data)).toBe(200);
  const restored = await restore("restore-apply", result.data.auditId, freshRestore.data.restoreDigest); expect(restored.status, JSON.stringify(restored.data)).toBe(200);
  expect(await shadow.readShadowRevision(db)).toBe(4);
  expect((await db.doc(`players/${source}`).get()).exists).toBe(true);
  expect((await db.doc(rosterPath).get()).get("playerId")).toBe(source);
  expect((await shadow.lookupShadowReferences(db, source)).paths).toEqual(expect.arrayContaining([rosterPath, reportPath, `players/${source}`]));
  expect((await shadow.lookupShadowReferences(db, target)).paths).not.toContain(rosterPath);
  await db.doc(reportPath).update({players: [{playerId: source, goals: 99}]});
  await expect(shadow.lookupShadowReferences(db, source)).rejects.toThrow("SHADOW_INDEX_DRIFT");
}, 180000);

it("I5 real Firestore transaction: abort after staging rolls back both index and document", async () => {
  const path = `i5Abort/row_${randomUUID()}`;
  const before = await shadow.readShadowRevision(db);
  await expect(db.runTransaction(async tx => {
    const context = await shadow.prepareShadowIndex(db, tx, before);
    shadow.stageShadowIndex(db, tx, context, [{path, after: {value: 1}}]);
    tx.create(db.doc(path), {value: 1});
    throw new Error("I5_FORCED_ABORT");
  })).rejects.toThrow("I5_FORCED_ABORT");
  expect((await db.doc(path).get()).exists).toBe(false);
  expect((await db.collection(shadow.SHADOW_ROWS).doc(shadow.shadowRowId(path)).get()).exists).toBe(false);
  expect(await shadow.readShadowRevision(db)).toBe(before);
});
