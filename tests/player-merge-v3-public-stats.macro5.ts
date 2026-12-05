import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import type { Firestore, DocumentData } from "firebase-admin/firestore";
import type { App } from "firebase-admin/app";

// Synthetic fixture only. Authentication is mocked; the merge route and database are real.
const projectId = "demo-ludi-player-merge-v3";
let db: Firestore;
let app: App;
let post: typeof import("@/app/api/admin/player-merge/route").POST;
vi.mock("server-only", () => ({}));
vi.mock("@/src/lib/requireAdminApi", () => ({ requireAdminApi: async (req: Request) => {
  if (req.headers.get("authorization") !== "Bearer demo") throw new Error("FORBIDDEN");
  return { uid: "demo-admin" };
} }));
vi.mock("@/src/lib/firebaseAdmin", () => ({ get adminDb() { return db; } }));
beforeAll(async () => {
  if (process.env.NODE_ENV !== "test" || process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:8188" ||
      process.env.FIREBASE_AUTH_EMULATOR_HOST !== "127.0.0.1:9099" ||
      process.env.GCLOUD_PROJECT !== projectId || process.env.GOOGLE_CLOUD_PROJECT !== projectId ||
      process.env.FIREBASE_ADMIN_PROJECT_ID !== projectId ||
      process.env.LUDI_PLAYER_MERGE_ENABLED !== "true" || process.env.LUDI_PLAYER_MERGE_V3_DEMO !== "true" ||
      process.env.LUDI_PLAYER_MERGE_V3_I5_DEMO === "true") throw new Error("SOLO EMULATORI DEMO MACRO 5");
  const { initializeApp } = await import("firebase-admin/app");
  const { getFirestore } = await import("firebase-admin/firestore");
  app = initializeApp({ projectId }, "macro5-stats-demo");
  db = getFirestore(app, "default");
  post = (await import("@/app/api/admin/player-merge/route")).POST;
});
afterAll(async () => {
  if (db) await db.terminate();
  if (app) await (await import("firebase-admin/app")).deleteApp(app);
});
async function call(body: Record<string, unknown>) {
  const result = await post(new Request("http://localhost/api/admin/player-merge", {
    method: "POST", headers: { "content-type": "application/json", authorization: "Bearer demo" },
    body: JSON.stringify(body),
  }) as NextRequest);
  const data = await result.json();
  expect(result.status, JSON.stringify(data)).toBe(200);
  return data;
}
const key = (season: string, player: string) => "sp_" + Buffer.from(JSON.stringify([season, player])).toString("base64url");
it("exports real emulator snapshots before merge, after merge and after exact restoration", async () => {
  const output = process.env.LUDI_MACRO5_EVIDENCE_PATH;
  if (!output || !isAbsolute(output)) throw new Error("Percorso evidenza temporanea obbligatorio");
  expect(await db.listCollections()).toHaveLength(0);
  const tag = randomUUID(), source = `s_${tag}`, target = `t_${tag}`;
  const defender = `d_${tag}`, forward = `f_${tag}`, season = `season_${tag}`, oldSeason = `old_${tag}`;
  const home = `home_${tag}`, away = `away_${tag}`;
  const teams = [home, away].map(id => ({ id, name: id, slug: id, primaryColor: "#000", secondaryColor: "#fff" }));
  const originals: Record<string, DocumentData> = {};
  for (const [id, firstName] of [[source, "Mario"], [target, "Mario"], [defender, "Luca"], [forward, "Paolo"]]) {
    originals[`players/${id}`] = { firstName, lastName: "Demo", competitionId: "demo" };
  }
  originals[`playerPrivateProfiles/${source}`] = { birthYear: 1990 };
  for (const [id, role, suffix] of [[source, "Portiere", "gk"], [defender, "Difensore", "def"], [forward, "Attaccante", "fwd"]]) {
    const roster = `roster_${suffix}_${tag}`;
    originals[`seasonPlayers/${roster}`] = { playerId: id, seasonId: season, teamId: home, role, status: "active" };
    originals[`seasonPlayerKeys/${key(season, id)}`] = { playerId: id, seasonId: season, seasonPlayerId: roster };
  }
  originals[`historicalPlayerSeasonStats/${oldSeason}__${source}`] = { playerId: source, seasonId: oldSeason, appearances: 12, goals: 9, assists: 5 };
  const performance = (id: string, vote: number, assists: number) => ({ playerId: id, teamId: home, status: "rated", vote, assists, yellowCards: 0, redCards: 0, directRedCards: 0 });
  for (let i = 0; i < 5; i++) {
    const matchId = `macro5_${tag}_${i}`;
    const present = [...(i < 3 ? [source, defender] : []), ...(i < 2 ? [forward] : [])];
    const performances = Object.fromEntries(present.map(id => [id, performance(id, id === source ? [8, 7, 9][i] : 7, id === source && i < 2 ? 1 : 0)]));
    const goals = i === 0 ? [{ id: "goal_1", teamId: home, type: "action", minute: 5, scorerPlayerId: source }] : [];
    originals[`matches/${matchId}`] = { seasonId: season, matchweek: i + 1, matchweekId: `mw${i + 1}`, homeTeamId: home, awayTeamId: away, status: "played", published: true, date: `2026-10-${String(i + 10)}`, time: "20:30", venue: "Ludi" };
    originals[`matchReports/${matchId}`] = { seasonId: season, matchId, status: "published", version: 1, data: {
      matchId, status: "played", homeScore: i === 0 ? 1 : 0, awayScore: [0, 1, 2, 3, 0][i], homePresentPlayerIds: present, awayPresentPlayerIds: [], performances, goals,
      ...(i === 0 ? { mvpPlayerId: source } : {}),
    } };
  }
  const batch = db.batch();
  for (const [path, value] of Object.entries(originals)) batch.set(db.doc(path), value);
  await batch.commit();
  const exact = async () => Object.fromEntries(await Promise.all(Object.keys(originals).map(async path => [path, (await db.doc(path).get()).data()])));
  const read = async (collection: string) => (await db.collection(collection).get()).docs.map(doc => ({ ...doc.data(), id: doc.id }));
  const snapshot = async () => ({ players: await read("players"), seasonPlayers: await read("seasonPlayers"), matches: await read("matches"), reports: await read("matchReports"), historical: await read("historicalPlayerSeasonStats"), teams });
  const baseline = await exact();
  const before = await snapshot();
  const ids = { targetPlayerId: target, sourcePlayerId: source };
  const preview = await call({ action: "preview", ...ids });
  expect(preview.applyAllowed).toBe(true);
  expect(await exact()).toEqual(baseline);
  const applied = await call({ action: "apply", ...ids, planDigest: preview.planDigest });
  expect(applied.completed).toBe(true);
  const merged = await snapshot();
  expect(merged.players.some(p => p.id === source)).toBe(false);
  expect((await db.doc(`playerMergeTombstones/${source}`).get()).get("targetPlayerId")).toBe(target);
  expect(merged.historical).toHaveLength(1);
  expect(merged.historical[0]).toMatchObject({ playerId: target, seasonId: oldSeason, appearances: 12, goals: 9, assists: 5 });
  const restore = await call({ action: "restore-preview", auditId: applied.auditId, confirmation: "RIPRISTINA" });
  await call({ action: "restore-apply", auditId: applied.auditId, restoreDigest: restore.restoreDigest, confirmation: "RIPRISTINA" });
  expect(await exact()).toEqual(baseline);
  expect((await db.doc(`playerMergeTombstones/${source}`).get()).exists).toBe(false);
  expect((await db.doc(`historicalPlayerSeasonStats/${oldSeason}__${target}`).get()).exists).toBe(false);
  expect((await db.doc(`seasonPlayerKeys/${key(season, target)}`).get()).exists).toBe(false);
  expect((await db.doc(`playerMergeLocks/global`).get()).exists).toBe(false);
  const restored = await snapshot();
  expect(restored).toEqual(before);
  writeFileSync(output, JSON.stringify({ schema: "macro5-v1", projectId, source, target, defender, forward, before, merged, restored }), { encoding: "utf8", flag: "wx" });
}, 180000);
