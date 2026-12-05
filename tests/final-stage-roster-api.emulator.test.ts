import { generateKeyPairSync } from "node:crypto";
import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import { createFinalStageRosterDemoClient, createFinalStageRosterServerCandidateClient } from "../src/services/final-stage/finalStageRosterDemoClient";
import { initializeApp as initializeClientApp, deleteApp as deleteClientApp } from "firebase/app";
import { getFirestore as getClientFirestore, terminate as terminateClientFirestore } from "firebase/firestore";
import { createFirebaseFinalStagePlayerApiRepository } from "../src/services/final-stage/finalStageRosterApiRepository";
import { NextRequest } from "next/server";
import { getApps, deleteApp } from "firebase-admin/app";
import type { Firestore } from "firebase-admin/firestore";
import { finalStageDemoApiEnabled } from "../src/services/final-stage/finalStageRosterDemoApi";
import { DEMO_PROJECT } from "../src/services/player/playerMergeSafety";

// Only the Next.js build-time marker is mocked; auth and writes are real emulator calls.
vi.mock("server-only", () => ({}));
let db: Firestore;
let post: typeof import("../app/api/admin/final-stage-roster/route").POST;
let token: string;
let ordinaryToken: string;
let uid: string;
let ordinaryUid: string;
const seasonId = "r44fs-api-season";
const teamId = "r44fs-api-team";
const playerId = "r44fs-api-player";
const row = { seasonId, teamId, playerId, role: "Attaccante" as const, shirtNumber: 8 };
const roster = () => db.collection("finalStagePlayers").where("seasonId", "==", seasonId).get();
const payload = { seasonId, players: [row] };
async function call(action: string, data: object, bearer?: string) {
  return post(new NextRequest("http://localhost/api/admin/final-stage-roster", {
    method: "POST", headers: { "Content-Type": "application/json", ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
    body: JSON.stringify({ action, payload: data }),
  }));
}
async function signUp(label: string) {
  const host = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  if (!finalStageDemoApiEnabled(process.env)) throw new Error("DEMO_ONLY");
  const response = await fetch(`http://${host}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-key`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: `${label}@example.invalid`, password: "Synthetic-only-123!", returnSecureToken: true }),
  });
  if (!response.ok) throw new Error(`Auth emulator signUp failed: ${response.status}`);
  const result = await response.json() as { idToken: string; localId: string };
  expect(result.idToken).toBeTruthy(); expect(result.localId).toBeTruthy();
  return result;
}
beforeAll(async () => {
  if (!finalStageDemoApiEnabled(process.env) || process.env.GOOGLE_CLOUD_PROJECT !== DEMO_PROJECT || getApps().length)
    throw new Error("SOLO EMULATORI DEMO");
  vi.stubEnv("FIREBASE_ADMIN_CLIENT_EMAIL", `synthetic@${DEMO_PROJECT}.iam.gserviceaccount.com`);
  vi.stubEnv("FIREBASE_ADMIN_PRIVATE_KEY", generateKeyPairSync("rsa", { modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } }).privateKey);
  const admin = await import("../src/lib/firebaseAdmin");
  db = admin.adminDb;
  if (Reflect.get(db, "projectId") !== DEMO_PROJECT) throw new Error("Invalid project");
  expect(await db.listCollections()).toHaveLength(0);
  post = (await import("../app/api/admin/final-stage-roster/route")).POST;
  const a = await signUp("r44fs-admin"); token = a.idToken; uid = a.localId;
  const b = await signUp("r44fs-ordinary"); ordinaryToken = b.idToken; ordinaryUid = b.localId;
  const batch = db.batch();
  batch.set(db.doc(`admins/${uid}`), { active: true });
  batch.set(db.doc(`seasons/${seasonId}`), { synthetic: true, status: "draft" });
  batch.set(db.doc(`seasons/${seasonId}/teamEntries/${teamId}`), { teamId, status: "active" });
  batch.set(db.doc(`players/${playerId}`), { synthetic: true });
  batch.set(db.doc("seasonPlayers/r44fs-api-membership"), { ...row, status: "active", createdAt: new Date() });
  await batch.commit();
});
afterAll(async () => {
  try { if (db) await db.terminate(); } finally {
    if (db) for (const app of getApps()) await deleteApp(app);
    vi.unstubAllEnvs();
  }
});
describe("R4.4D Final Stage real emulator API", () => {
  it("permits the local UI runtime only on the demo project and never overwrites existing Shadow state", async () => {
    const season = "local-ui-season", team = "local-ui-team", player = "local-ui-player";
    const entry = { seasonId: season, teamId: team, playerId: player, role: "Attaccante" };
    const batch = db.batch();
    batch.set(db.doc(`seasons/${season}`), { synthetic: true, status: "active" });
    batch.set(db.doc(`seasons/${season}/teamEntries/${team}`), { teamId: team });
    batch.set(db.doc(`players/${player}`), { synthetic: true });
    batch.set(db.doc(`seasonPlayers/${player}-membership`), { ...entry, status: "active", createdAt: new Date() });
    await batch.commit();
    const shadow = db.doc("playerMergeShadowIndexState/global");
    const orphan = db.doc("playerMergeShadowIndexRows/local-ui-orphan");
    expect((await shadow.get()).exists).toBe(false);
    expect((await db.collection("playerMergeShadowIndexRows").limit(1).get()).empty).toBe(true);
    const overrides = { NODE_ENV: "development", NEXT_PUBLIC_FIREBASE_PROJECT_ID: DEMO_PROJECT,
      NEXT_PUBLIC_USE_FIREBASE_EMULATORS: "true", LUDI_FINAL_STAGE_LOCAL_UI: "true", LUDI_PLAYER_MERGE_V3_I5_DEMO: "false" };
    const previous = Object.fromEntries(Object.keys(overrides).map(key => [key, process.env[key]]));
    const query = db.collection("finalStagePlayers").where("seasonId", "==", season);
    try {
      for (const [key, value] of Object.entries(overrides)) vi.stubEnv(key, value);
      await shadow.set({ synthetic: true });
      const rejected = await call("import", { seasonId: season, players: [entry] }, token);
      expect(rejected.status).toBe(409);
      expect(await rejected.json()).toEqual({ error: "FINAL_STAGE_SHADOW_STATE_PRESENT" });
      expect((await query.get()).empty).toBe(true);
      await shadow.delete();
      await orphan.set({ synthetic: true });
      expect((await call("import", { seasonId: season, players: [entry] }, token)).status).toBe(409);
      await orphan.delete();
      expect((await call("replace", { seasonId: season, replaceTeamId: team, players: [entry] }, token)).status).toBe(400);
      const allowed = await call("import", { seasonId: season, players: [entry] }, token);
      expect(allowed.status).toBe(200);
      const current = (await query.get()).docs[0];
      expect(current).toBeDefined();
      const expectedRoster = [{ id: current.id, playerId: player, role: "Attaccante", shirtNumber: null }];
      expect((await call("replace", { seasonId: season, replaceTeamId: team, players: [entry], expectedRoster }, token)).status).toBe(200);
      expect((await query.get()).size).toBe(1);
      expect((await call("replace", { seasonId: season, replaceTeamId: team, players: [], expectedRoster }, token)).status).toBe(409);
      expect((await query.get()).size).toBe(1);
      expect((await shadow.get()).exists).toBe(false);
    } finally {
      for (const [key, value] of Object.entries(previous)) vi.stubEnv(key, value);
      await orphan.delete();
      await shadow.delete();
    }
  });
  it("rejects missing and invalid tokens without writes", async () => {
    expect((await call("import", payload)).status).toBe(401);
    expect((await call("import", payload, "invalid-token")).status).toBe(401);
    expect((await roster()).size).toBe(0);
  });
  it("rejects authenticated ordinary and inactive administrators", async () => {
    expect((await call("import", payload, ordinaryToken)).status).toBe(403);
    await db.doc(`admins/${ordinaryUid}`).set({ active: false });
    expect((await call("import", payload, ordinaryToken)).status).toBe(403);
    expect((await roster()).size).toBe(0);
  });
  it("rechecks the actor after authorization, before import, replace, edit and remove", async () => {
    const { writeFinalStageRosterServerCandidate, editFinalStageRosterServerCandidate } = await import("../src/services/final-stage/finalStageRosterDemo");
    const { requireAdminApi } = await import("../src/lib/requireAdminApi");
    const adminRef = db.doc(`admins/${uid}`);
    const request = new NextRequest("http://localhost/api/admin/final-stage-roster", { headers: { Authorization: `Bearer ${token}` } });
    const actor = await requireAdminApi(request);
    expect(actor.uid).toBe(uid);
    await writeFinalStageRosterServerCandidate(db, payload, actor.uid);
    const before = (await roster()).docs[0];
    const edit = { seasonId, finalStagePlayerId: before.id, expectedPlayerId: playerId };
    const shadowRef = db.doc("playerMergeShadowIndexState/global");
    const shadowBefore = await shadowRef.get();
    await adminRef.update({ active: false });
    try {
      await expect(writeFinalStageRosterServerCandidate(db, payload, actor.uid)).rejects.toThrow("FORBIDDEN");
      await expect(writeFinalStageRosterServerCandidate(db, { ...payload, replaceTeamId: teamId }, actor.uid)).rejects.toThrow("FORBIDDEN");
      await expect(editFinalStageRosterServerCandidate(db, { ...edit, action: "update", teamId, role: "Difensore" }, actor.uid)).rejects.toThrow("FORBIDDEN");
      await expect(editFinalStageRosterServerCandidate(db, { ...edit, action: "remove" }, actor.uid)).rejects.toThrow("FORBIDDEN");
      expect((await roster()).size).toBe(1);
      expect((await before.ref.get()).data()).toEqual(before.data());
      expect((await db.doc(`players/${playerId}`).get()).exists).toBe(true);
      expect((await shadowRef.get()).data()).toEqual(shadowBefore.data());
    } finally {
      await adminRef.update({ active: true });
      await editFinalStageRosterServerCandidate(db, { ...edit, action: "remove" }, actor.uid);
    }
  });
  it("imports through authenticated POST and rejects a duplicate", async () => {
    const response = await call("import", payload, token);
    expect(await response.json()).toEqual({ result: { created: 1, removed: 0 } });
    expect(response.status).toBe(200);
    expect((await call("import", payload, token)).status).toBe(409);
    expect((await roster()).size).toBe(1);
  });
  it("rejects stale identity and global lock, preserving registration", async () => {
    const original = (await roster()).docs[0];
    const edit = { seasonId, finalStagePlayerId: original.id, expectedPlayerId: "r44fs-stale", teamId, role: "Difensore" };
    expect((await call("update", edit, token)).status).toBe(409);
    const lock = db.doc("playerMergeLocks/global");
    await lock.set({ synthetic: true });
    try { expect((await call("remove", { ...edit, expectedPlayerId: playerId }, token)).status).toBe(409); }
    finally { await lock.delete(); }
    expect((await original.ref.get()).data()).toEqual(original.data());
  });
  it("replaces, edits and removes through POST without deleting player profile", async () => {
    expect((await call("replace", { ...payload, replaceTeamId: teamId }, token)).status).toBe(200);
    const snapshot = await roster(); expect(snapshot.size).toBe(1);
    const ref = snapshot.docs[0].ref;
    const edit = { seasonId, finalStagePlayerId: ref.id, expectedPlayerId: playerId, teamId, role: "Difensore", shirtNumber: 9 };
    expect((await call("update", edit, token)).status).toBe(200);
    expect((await ref.get()).data()).toMatchObject({ playerId, role: "Difensore", shirtNumber: 9 });
    expect((await call("remove", edit, token)).status).toBe(200);
    expect((await roster()).size).toBe(0);
    expect((await db.doc(`players/${playerId}`).get()).exists).toBe(true);
  });
  it("round trips the client adapter through authenticated POST and real emulator writes", async () => {
    expect((await roster()).size).toBe(0);
    const transport = vi.fn(async (path: string, init: RequestInit) => {
      expect(path).toBe("/api/admin/final-stage-roster");
      return post(new NextRequest(`http://localhost${path}`, {
        method: init.method, headers: init.headers, body: init.body as string,
      }));
    });
    const client = createFinalStageRosterDemoClient({ projectId: DEMO_PROJECT,
      getIdToken: async () => token, transport });
    await client.createMany([row]);
    const original = (await roster()).docs[0];
    expect(original.data()).toMatchObject(row);
    await expect(client.createMany([row])).rejects.toThrow();
    expect((await roster()).size).toBe(1);
    await client.replaceTeamPlayers({ seasonId, teamId, players: [row] });
    const registered = (await roster()).docs[0];
    const snapshot = { id: registered.id, seasonId, playerId };
    await client.update(snapshot, { finalStagePlayerId: registered.id, teamId, role: "Difensore", shirtNumber: 11 });
    const updated = (await registered.ref.get()).data();
    expect(updated).toMatchObject({ playerId, role: "Difensore", shirtNumber: 11 });
    const stale = { ...snapshot, playerId: "r44fs-stale" };
    const calls = transport.mock.calls.length;
    await expect(client.remove(stale)).rejects.toThrow();
    expect(transport).toHaveBeenCalledTimes(calls + 1);
    expect((await registered.ref.get()).data()).toEqual(updated);
    const unauthorized = createFinalStageRosterDemoClient({ projectId: DEMO_PROJECT,
      getIdToken: async () => ordinaryToken, transport });
    await expect(unauthorized.remove(snapshot)).rejects.toThrow("ADMIN_AUTH_REQUIRED");
    const deniedResponse = await transport.mock.results[transport.mock.results.length - 1].value;
    expect(deniedResponse.status).toBe(403);
    expect((await registered.ref.get()).data()).toEqual(updated);
    await client.remove(snapshot);
    expect((await roster()).size).toBe(0);
    expect((await db.doc(`players/${playerId}`).get()).exists).toBe(true);
  });
  it("round trips ordinary ID shapes and legacy team aliases through the demo-only candidate", async () => {
    const season = "candidate-season-2026";
    const team = "candidate-team";
    const player = "candidate-player";
    const entry = { seasonId: season, teamId: team, playerId: player, role: "Attaccante" as const, shirtNumber: 9 };
    const batch = db.batch();
    batch.set(db.doc(`seasons/${season}`), { synthetic: true, status: "active", regularSeasonClosed: true });
    batch.set(db.doc(`seasons/${season}/teamEntries/legacy-entry`), { teamId: team, status: "active" });
    batch.set(db.doc(`players/${player}`), { synthetic: true });
    batch.set(db.doc("seasonPlayers/candidate-membership"), { ...entry, status: "active", createdAt: null });
    await batch.commit();
    const query = db.collection("finalStagePlayers").where("seasonId", "==", season);
    const index = db.collection("playerMergeShadowIndexRows");
    const client = createFinalStageRosterServerCandidateClient({ projectId: DEMO_PROJECT,
      getIdToken: async () => token, transport: (path, init) => post(new NextRequest(`http://localhost${path}`, {
        method: init.method, headers: init.headers, body: init.body as string,
      })) });
    const previousShadow = process.env.LUDI_PLAYER_MERGE_V3_I5_DEMO;
    vi.stubEnv("LUDI_PLAYER_MERGE_V3_I5_DEMO", "true");
    try {
      await client.createMany([entry]);
      expect((await query.get()).size).toBe(1);
      await client.replaceTeamPlayers({ seasonId: season, teamId: team, players: [entry] });
      const registered = (await query.get()).docs[0];
      const identity = { id: registered.id, seasonId: season, playerId: player };
      await client.update(identity, { finalStagePlayerId: registered.id, teamId: team, role: "Difensore", shirtNumber: 10 });
      expect((await registered.ref.get()).data()).toMatchObject({ playerId: player, role: "Difensore", shirtNumber: 10 });
      const indexed = await index.where("documentPath", "==", registered.ref.path).get();
      expect(indexed.size).toBe(1);
      expect(indexed.docs[0].get("authorization")).toBe(false);
      await client.remove(identity);
      expect((await query.get()).empty).toBe(true);
      expect((await index.where("documentPath", "==", registered.ref.path).get()).empty).toBe(true);
      expect((await db.doc(`players/${player}`).get()).exists).toBe(true);
    } finally { vi.stubEnv("LUDI_PLAYER_MERGE_V3_I5_DEMO", previousShadow); }
  });
  it("accepts documented legacy membership and rejects conflicting competition on update", async () => {
    const season = "r47c-legacy-season", team = "r47c-legacy-team", player = "r47c-legacy-player";
    const entry = { seasonId: season, teamId: team, playerId: player, role: "Attaccante" };
    const membership = db.doc("seasonPlayers/r47c-legacy-membership");
    const batch = db.batch();
    batch.set(db.doc(`seasons/${season}`), { synthetic: true, status: "active", competitionId: "r47c-comp" });
    batch.set(db.doc(`seasons/${season}/teamEntries/${team}`), { teamId: team, status: "active" });
    batch.set(db.doc(`players/${player}`), { synthetic: true });
    batch.set(membership, { ...entry, status: "active", joinedAt: "2025-02-28", competitionId: "r47c-comp" });
    await batch.commit();
    const response = await call("import", { seasonId: season, players: [entry] }, token);
    expect(response.status).toBe(200);
    const snapshot = await db.collection("finalStagePlayers").where("seasonId", "==", season).get();
    expect(snapshot.size).toBe(1);
    const registered = snapshot.docs[0];
    await membership.update({ competitionId: "wrong-comp" });
    const denied = await call("update", { seasonId: season, finalStagePlayerId: registered.id,
      expectedPlayerId: player, teamId: team, role: "Difensore" }, token);
    expect(denied.status).toBe(409);
    expect(await denied.json()).toEqual({ error: "FINAL_STAGE_INELIGIBLE" });
    expect((await registered.ref.get()).get("role")).toBe("Attaccante");
  });
  it("rejects missing membership timestamps and ambiguous legacy team aliases", async () => {
    const season = "candidate-invalid-season";
    const team = "candidate-invalid-team";
    const player = "candidate-invalid-player";
    const entry = { seasonId: season, teamId: team, playerId: player, role: "Attaccante" };
    const seasonRef = db.doc(`seasons/${season}`);
    const membership = db.doc("seasonPlayers/candidate-invalid-membership");
    const batch = db.batch();
    batch.set(seasonRef, { synthetic: true, status: "active" });
    batch.set(seasonRef.collection("teamEntries").doc(team), { teamId: team });
    batch.set(db.doc(`players/${player}`), { synthetic: true });
    batch.set(membership, { ...entry, status: "active" });
    await batch.commit();
    const query = db.collection("finalStagePlayers").where("seasonId", "==", season);
    const body = { seasonId: season, players: [entry] };
    let response = await call("import", body, token);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "FINAL_STAGE_INELIGIBLE" });
    await membership.update({ createdAt: new Date() });
    await seasonRef.collection("teamEntries").doc("candidate-duplicate-alias").set({ teamId: team });
    response = await call("import", body, token);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "FINAL_STAGE_TEAM_NOT_REGISTERED" });
    expect((await query.get()).empty).toBe(true);
  });
  it("keeps ordinary IDs confined to synthetic seasons and rejects mixed seasons or path segments", async () => {
    const season = "candidate-unmarked-season";
    const player = "candidate-unmarked-player";
    const entry = { seasonId: season, teamId: "candidate-team", playerId: player, role: "Attaccante" };
    const batch = db.batch();
    batch.set(db.doc(`seasons/${season}`), { status: "active" });
    batch.set(db.doc(`players/${player}`), { synthetic: true });
    await batch.commit();
    const body = { seasonId: season, players: [entry] };
    let response = await call("import", body, token);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "FINAL_STAGE_DEMO_SEASON_NOT_WRITABLE" });
    for (const invalid of [{ ...entry, seasonId: "other-season" }, { ...entry, playerId: "nested/player" }]) {
      response = await call("import", { seasonId: season, players: [invalid] }, token);
      expect(response.status).toBe(400);
    }
    expect((await db.collection("finalStagePlayers").where("seasonId", "==", season).get()).empty).toBe(true);
    const getIdToken = vi.fn(async () => token);
    const transport = vi.fn(async () => { throw new Error("UNEXPECTED_TRANSPORT"); });
    const nonDemoClient = createFinalStageRosterServerCandidateClient({ projectId: "ludi-os", getIdToken, transport });
    await expect(nonDemoClient.createMany([{ ...entry, role: "Attaccante" }])).rejects.toThrow("DEMO_ONLY");
    expect(getIdToken).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });
  it("uses the shared Firestore reads and API-only writes in the explicit demo repository", async () => {
    const season = "repository-season";
    const team = "repository-team";
    const player = "repository-player";
    const successor = "repository-successor";
    const entry = { seasonId: season, teamId: team, playerId: player, role: "Attaccante" as const };
    const batch = db.batch();
    batch.set(db.doc(`seasons/${season}`), { synthetic: true, status: "active", regularSeasonClosed: true });
    batch.set(db.doc(`seasons/${season}/teamEntries/${team}`), { teamId: team, status: "active" });
    for (const id of [player, successor]) {
      batch.set(db.doc(`players/${id}`), { synthetic: true });
      batch.set(db.doc(`seasonPlayers/${id}-membership`), { ...entry, playerId: id, status: "active", createdAt: new Date() });
    }
    await batch.commit();
    const app = initializeClientApp({ projectId: DEMO_PROJECT, apiKey: "demo-key" }, "r44-final-stage-repository");
    const transport = vi.fn(async (path: string, init: RequestInit) => post(new NextRequest(`http://localhost${path}`, {
      method: init.method, headers: init.headers, body: init.body as string,
    })));
    try {
      const repo = createFirebaseFinalStagePlayerApiRepository({ app, getIdToken: async () => token, transport });
      expect(await repo.getBySeason(season)).toEqual([]);
      await repo.createMany([entry]);
      const imported = await repo.getByTeam({ seasonId: season, teamId: team });
      expect(imported).toHaveLength(1);
      expect(imported[0]).toMatchObject(entry);
      expect(imported[0].shirtNumber).toBeUndefined();
      const subscribed = await new Promise<string[]>((resolve, reject) => {
        const timer = setTimeout(() => { stop?.(); reject(new Error("Subscription timed out")); }, 15000);
        const stop = repo.subscribeBySeason(season, rows => {
          if (rows.length === 1) { clearTimeout(timer); stop?.(); resolve(rows.map(row => row.playerId)); }
        }, error => { clearTimeout(timer); stop?.(); reject(error); });
      });
      expect(subscribed).toEqual([player]);
      await repo.replaceTeamPlayers({ seasonId: season, teamId: team, players: [entry] });
      const displayed = (await repo.getBySeason(season))[0];
      expect(await repo.getById(displayed.id)).toEqual(displayed);
      const edit = { finalStagePlayerId: displayed.id, teamId: team, role: "Difensore" as const, shirtNumber: 11 };
      await repo.update(displayed, edit);
      expect(await repo.getById(displayed.id)).toMatchObject({ playerId: player, role: "Difensore", shirtNumber: 11 });
      // Synthetic admin fixture models a registration whose identity changed after display.
      const ref = db.doc(`finalStagePlayers/${displayed.id}`);
      await ref.update({ playerId: successor });
      const changed = (await ref.get()).data();
      const calls = transport.mock.calls.length;
      await expect(repo.update(displayed, edit)).rejects.toThrow("FINAL_STAGE_STALE_IDENTITY");
      await expect(repo.remove(displayed)).rejects.toThrow("FINAL_STAGE_STALE_IDENTITY");
      expect(transport).toHaveBeenCalledTimes(calls + 2);
      expect((await ref.get()).data()).toEqual(changed);
      const refreshed = await repo.getById(displayed.id);
      expect(refreshed).toMatchObject({ playerId: successor });
      if (!refreshed) throw new Error("Missing synthetic registration");
      await repo.remove(refreshed);
      expect(await repo.getByTeam({ seasonId: season, teamId: team })).toEqual([]);
      expect(await repo.getById(displayed.id)).toBeUndefined();
      expect((await db.doc(`players/${player}`).get()).exists).toBe(true);
      expect((await db.doc(`players/${successor}`).get()).exists).toBe(true);
    } finally {
      await terminateClientFirestore(getClientFirestore(app, "default"));
      await deleteClientApp(app);
    }
  });
  it("refuses repository creation for another project or a non-loopback emulator host", async () => {
    const otherApp = initializeClientApp({ projectId: "demo-r44-other", apiKey: "demo-key" }, "r44-other-repository");
    const app = initializeClientApp({ projectId: DEMO_PROJECT, apiKey: "demo-key" }, "r44-host-repository");
    const getIdToken = vi.fn(async () => token);
    const transport = vi.fn(async () => { throw new Error("UNEXPECTED_TRANSPORT"); });
    const host = process.env.FIRESTORE_EMULATOR_HOST;
    try {
      expect(() => createFirebaseFinalStagePlayerApiRepository({ app: otherApp, getIdToken, transport })).toThrow("DEMO_ONLY");
      vi.stubEnv("FIRESTORE_EMULATOR_HOST", "example.invalid:8080");
      expect(() => createFirebaseFinalStagePlayerApiRepository({ app, getIdToken, transport })).toThrow("DEMO_ONLY");
      expect(getIdToken).not.toHaveBeenCalled();
      expect(transport).not.toHaveBeenCalled();
    } finally {
      vi.stubEnv("FIRESTORE_EMULATOR_HOST", host);
      await deleteClientApp(otherApp);
      await deleteClientApp(app);
    }
  });

});
