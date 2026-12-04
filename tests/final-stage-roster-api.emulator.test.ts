import { generateKeyPairSync } from "node:crypto";
import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import { createFinalStageRosterDemoClient } from "../src/services/final-stage/finalStageRosterDemoClient";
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
});
