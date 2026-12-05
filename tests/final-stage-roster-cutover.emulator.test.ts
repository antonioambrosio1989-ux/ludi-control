import { generateKeyPairSync } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { initializeApp as initializeClientApp, deleteApp as deleteClientApp, type FirebaseApp } from "firebase/app";
import { connectAuthEmulator, createUserWithEmailAndPassword, getAuth } from "firebase/auth";
import { doc, getDocFromServer, getFirestore, setDoc, updateDoc, deleteDoc, writeBatch, terminate } from "firebase/firestore";
import { getApps, deleteApp } from "firebase-admin/app";
import type { Firestore } from "firebase-admin/firestore";
import { NextRequest } from "next/server";
import { createFirebaseFinalStagePlayerApiRepository } from "../src/services/final-stage/finalStageRosterApiRepository";
import { finalStageDemoApiEnabled } from "../src/services/final-stage/finalStageRosterDemoApi";
import { DEMO_PROJECT } from "../src/services/player/playerMergeSafety";
import { SHADOW_REVISION_PATH, SHADOW_ROWS, shadowRowId } from "../src/services/player/playerMergeShadowIndex";

// The actual API, authentication and Firestore transactions are exercised.
// Only the Next.js build-time marker is mocked.
vi.mock("server-only", () => ({}));
let db: Firestore;
let post: typeof import("../app/api/admin/final-stage-roster/route").POST;
let adminClient: Awaited<ReturnType<typeof makeClient>>;
let ordinaryClient: Awaited<ReturnType<typeof makeClient>>;
let publicClient: ReturnType<typeof makePublicClient>;
const clientApps: FirebaseApp[] = [];

function assertCutoverEnvironment() {
  if (process.env.LUDI_FINAL_STAGE_CUTOVER_DEMO !== "true" || !finalStageDemoApiEnabled(process.env) ||
      process.env.GOOGLE_CLOUD_PROJECT !== DEMO_PROJECT || process.env.LUDI_PLAYER_MERGE_V3_I5_DEMO !== "true" ||
      process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:8080" ||
      process.env.FIREBASE_AUTH_EMULATOR_HOST !== "127.0.0.1:9099")
    throw new Error("CUTOVER: SOLO EMULATORI DEMO LOCALI");
}
function makePublicClient(label: string) {
  assertCutoverEnvironment();
  const app = initializeClientApp({ projectId: DEMO_PROJECT, apiKey: "demo-key" }, label);
  clientApps.push(app);
  const transport = vi.fn(async (path: string, init: RequestInit) => post(new NextRequest(`http://localhost${path}`, {
    method: init.method, headers: init.headers, body: init.body as string,
  })));
  const auth = getAuth(app);
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  const repo = createFirebaseFinalStagePlayerApiRepository({ app,
    getIdToken: async () => auth.currentUser ? auth.currentUser.getIdToken() : null, transport });
  return { app, auth, repo, transport, clientDb: getFirestore(app, "default") };
}
async function makeClient(label: string) {
  const client = makePublicClient(label);
  const credential = await createUserWithEmailAndPassword(client.auth, `${label}@example.invalid`, "Synthetic-only-123!");
  return { ...client, uid: credential.user.uid };
}
beforeAll(async () => {
  assertCutoverEnvironment();
  if (getApps().length) throw new Error("Unexpected existing Admin SDK app");
  vi.stubEnv("FIREBASE_ADMIN_CLIENT_EMAIL", `synthetic@${DEMO_PROJECT}.iam.gserviceaccount.com`);
  vi.stubEnv("FIREBASE_ADMIN_PRIVATE_KEY", generateKeyPairSync("rsa", { modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } }).privateKey);
  const admin = await import("../src/lib/firebaseAdmin");
  db = admin.adminDb;
  if (Reflect.get(db, "projectId") !== DEMO_PROJECT) throw new Error("Invalid project");
  expect(await db.listCollections()).toHaveLength(0);
  post = (await import("../app/api/admin/final-stage-roster/route")).POST;
  adminClient = await makeClient("r44-cutover-admin");
  ordinaryClient = await makeClient("r44-cutover-ordinary");
  publicClient = makePublicClient("r44-cutover-public");
  await db.doc(`admins/${adminClient.uid}`).set({ active: true });
  expect((await getDocFromServer(doc(adminClient.clientDb, `admins/${adminClient.uid}`))).data()).toEqual({ active: true });
});
afterAll(async () => {
  try {
    for (const app of clientApps) {
      await terminate(getFirestore(app, "default"));
      await deleteClientApp(app);
    }
  } finally {
    try { if (db) await db.terminate(); } finally {
      if (db) for (const app of getApps()) await deleteApp(app);
      vi.unstubAllEnvs();
    }
  }
});
async function fixture(label: string) {
  const seasonId = `cutover-season-${label}`;
  const teamId = `cutover-team-${label}`;
  const playerId = `cutover-player-${label}`;
  const row = { seasonId, teamId, playerId, role: "Attaccante" as const, shirtNumber: 8 };
  const batch = db.batch();
  batch.set(db.doc(`seasons/${seasonId}`), { synthetic: true, status: "active", regularSeasonClosed: true });
  batch.set(db.doc(`seasons/${seasonId}/teamEntries/${teamId}`), { teamId, status: "active" });
  batch.set(db.doc(`players/${playerId}`), { synthetic: true });
  batch.set(db.doc(`seasonPlayers/${playerId}-membership`), { ...row, status: "active", createdAt: new Date() });
  await batch.commit();
  return { row, seasonId, teamId, playerId, roster: () => db.collection("finalStagePlayers").where("seasonId", "==", seasonId).get() };
}
const permissionDenied = { code: "permission-denied" };

describe("R4.4D Final Stage restrictive rules cutover (emulator only)", () => {
  it("blocks direct create, update and delete even for a verified active admin; retains public reads", async () => {
    const f = await fixture("direct");
    // Positive control: this authenticated admin can make an ordinary synthetic
    // profile update under the unchanged players rules, with no global lock.
    await updateDoc(doc(adminClient.clientDb, `players/${f.playerId}`), { cutoverPositiveControl: true });
    expect((await db.doc(`players/${f.playerId}`).get()).get("cutoverPositiveControl")).toBe(true);
    const ref = db.doc("finalStagePlayers/cutover-direct-existing");
    await ref.set(f.row);
    const existing = doc(adminClient.clientDb, ref.path);
    const fresh = doc(adminClient.clientDb, "finalStagePlayers/cutover-direct-new");
    await expect(setDoc(fresh, f.row)).rejects.toMatchObject(permissionDenied);
    await expect(updateDoc(existing, { shirtNumber: 11 })).rejects.toMatchObject(permissionDenied);
    await expect(deleteDoc(existing)).rejects.toMatchObject(permissionDenied);
    expect((await ref.get()).data()).toEqual(f.row);
    expect((await db.doc(fresh.path).get()).exists).toBe(false);
    expect(await publicClient.repo.getBySeason(f.seasonId)).toHaveLength(1);
    expect(await ordinaryClient.repo.getByTeam({ seasonId: f.seasonId, teamId: f.teamId })).toHaveLength(1);
  });

  it("blocks the old atomic client replacement batch without modifying either registration", async () => {
    const f = await fixture("batch");
    const old = db.doc("finalStagePlayers/cutover-batch-existing");
    await old.set(f.row);
    const fresh = doc(adminClient.clientDb, "finalStagePlayers/cutover-batch-new");
    const batch = writeBatch(adminClient.clientDb);
    batch.delete(doc(adminClient.clientDb, old.path));
    batch.set(fresh, { ...f.row, shirtNumber: 99 });
    await expect(batch.commit()).rejects.toMatchObject(permissionDenied);
    expect((await old.get()).data()).toEqual(f.row);
    expect((await db.doc(fresh.path).get()).exists).toBe(false);
    expect((await f.roster()).size).toBe(1);
  });

  it("allows authenticated API import, replace, update and remove with restrictive rules and blocks bypasses", async () => {
    const f = await fixture("api");
    const repo = adminClient.repo;
    await expect(ordinaryClient.repo.createMany([f.row])).rejects.toThrow("ADMIN_AUTH_REQUIRED");
    expect((await ordinaryClient.transport.mock.results.at(-1)?.value)?.status).toBe(403);
    expect((await f.roster()).empty).toBe(true);
    await repo.createMany([f.row]);
    const first = (await f.roster()).docs[0];
    const firstShadow = db.collection(SHADOW_ROWS).doc(shadowRowId(first.ref.path));
    const revision = db.doc(SHADOW_REVISION_PATH);
    expect((await firstShadow.get()).get("documentPath")).toBe(first.ref.path);
    const firstEpoch = (await revision.get()).get("epoch");
    expect(typeof firstEpoch).toBe("number");
    await repo.replaceTeamPlayers({ seasonId: f.seasonId, teamId: f.teamId, players: [{ ...f.row, shirtNumber: 10 }] });
    expect((await first.ref.get()).exists).toBe(false);
    expect((await firstShadow.get()).exists).toBe(false);
    expect((await revision.get()).get("epoch")).toBe(firstEpoch + 1);
    const displayed = (await repo.getByTeam({ seasonId: f.seasonId, teamId: f.teamId }))[0];
    expect(displayed).toMatchObject({ playerId: f.playerId, shirtNumber: 10 });
    await repo.update(displayed, { finalStagePlayerId: displayed.id, teamId: f.teamId, role: "Difensore", shirtNumber: 11 });
    expect(await publicClient.repo.getById(displayed.id)).toMatchObject({ playerId: f.playerId, role: "Difensore", shirtNumber: 11 });
    const current = db.doc(`finalStagePlayers/${displayed.id}`);
    const currentShadow = db.collection(SHADOW_ROWS).doc(shadowRowId(current.path));
    const before = (await current.get()).data();
    const beforeShadow = (await currentShadow.get()).data();
    const beforeRevision = (await revision.get()).data();
    expect(beforeShadow).toMatchObject({ documentPath: current.path, coverage: "partial", authorization: false });
    expect(beforeRevision).toMatchObject({ epoch: firstEpoch + 2 });
    await expect(repo.remove({ ...displayed, playerId: "cutover-stale-player" })).rejects.toThrow("FINAL_STAGE_STALE_IDENTITY");
    expect((await current.get()).data()).toEqual(before);
    const lock = db.doc("playerMergeLocks/global");
    await lock.set({ synthetic: true });
    try {
      await expect(repo.remove(displayed)).rejects.toThrow("PLAYER_MERGE_BUSY");
      expect((await current.get()).data()).toEqual(before);
    } finally { await lock.delete(); }
    expect((await currentShadow.get()).data()).toEqual(beforeShadow);
    expect((await revision.get()).data()).toEqual(beforeRevision);
    await repo.remove(displayed);
    expect((await currentShadow.get()).exists).toBe(false);
    expect((await revision.get()).get("epoch")).toBe(firstEpoch + 3);
    expect((await f.roster()).empty).toBe(true);
    expect((await db.doc(`players/${f.playerId}`).get()).exists).toBe(true);
  });
  it("routes the actual Control repository used by the roster screen through the authenticated API", async () => {
    const f = await fixture("screen");
    const transport = vi.fn(async (path: string, init: RequestInit) => post(new NextRequest(`http://localhost${path}`, {
      method: init.method, headers: init.headers, body: init.body as string,
    })));
    vi.doMock("@/src/lib/firebase", () => ({ app: adminClient.app, db: adminClient.clientDb, auth: adminClient.auth }));
    const originalFetch = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
      input === "/api/admin/final-stage-roster" && init ? transport(input, init) : originalFetch(input, init));
    try {
      const { FirebaseFinalStagePlayerRepository: repository } = await import("../src/services/final-stage/FirebaseFinalStagePlayerRepository");
      await repository.replaceTeamPlayers({ seasonId: f.seasonId, teamId: f.teamId, players: [f.row], expectedRoster: [] });
      const saved = await repository.getByTeam({ seasonId: f.seasonId, teamId: f.teamId });
      expect(saved).toHaveLength(1);
      expect(saved[0]).toMatchObject(f.row);
      expect(transport).toHaveBeenCalledTimes(1);
      await repository.update(saved[0], { finalStagePlayerId: saved[0].id, teamId: f.teamId, role: "Difensore", shirtNumber: 12 });
      expect((await repository.getById(saved[0].id))?.shirtNumber).toBe(12);
      const revision = db.doc(SHADOW_REVISION_PATH);
      const before = (await revision.get()).data();
      await expect(repository.replaceTeamPlayers({ seasonId: f.seasonId, teamId: f.teamId, players: [f.row], expectedRoster: saved })).rejects.toThrow("FINAL_STAGE_STALE_ROSTER");
      expect((await repository.getById(saved[0].id))?.shirtNumber).toBe(12);
      expect((await revision.get()).data()).toEqual(before);
      await repository.remove(saved[0]);
      expect((await f.roster()).empty).toBe(true);
      expect((await db.doc(`players/${f.playerId}`).get()).exists).toBe(true);
      expect(transport).toHaveBeenCalledTimes(4);
    } finally {
      vi.unstubAllGlobals();
      vi.doUnmock("@/src/lib/firebase");
    }
  });

});
