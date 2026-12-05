import { generateKeyPairSync } from "node:crypto";
import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { getApps, deleteApp } from "firebase-admin/app";
import type { Firestore } from "firebase-admin/firestore";
import { createCommunicationDemoClient } from "../src/services/discipline/communicationDemoClient";
import { communicationDemoApiEnabled } from "../src/services/discipline/communicationDemoEnvironment";
import { DEMO_PROJECT } from "../src/services/player/playerMergeSafety";
import type { OfficialCommunication } from "../src/types/OfficialCommunication";
import type { FinalStageOfficialCommunication } from "../src/types/FinalStageOfficialCommunication";

vi.mock("server-only", () => ({}));
let db: Firestore;
let post: typeof import("../app/api/admin/communications/route").POST;
let token: string, ordinaryToken: string, ordinaryUid: string;
const seasonId = "r44comm-api-season", playerId = "r44comm-api-player";
const target = { seasonId, week: 1, phase: "regular" as const };
const sanction = { id: "judge-api", playerId, playerName: "Demo Player", teamId: "demo-team", teamName: "Demo Team", suspensionMatches: 2 };
const content = { title: "API demo", judgeSanctions: [sanction], directRedSanctions: [], accumulationSanctions: [], warnings: [], clubFines: [] };
async function call(body: unknown, bearer?: string) {
  return post(new NextRequest("http://localhost/api/admin/communications", { method: "POST",
    headers: { "Content-Type": "application/json", ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) }, body: JSON.stringify(body) }));
}
async function signUp(label: string) {
  if (!communicationDemoApiEnabled(process.env)) throw new Error("SOLO EMULATORI DEMO");
  const response = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-key`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: `${label}@example.invalid`, password: "Synthetic-only-123!", returnSecureToken: true }),
  });
  if (!response.ok) throw new Error(`Auth emulator signUp failed: ${response.status}`);
  return await response.json() as { idToken: string; localId: string };
}
function client() {
  return createCommunicationDemoClient({ enabled: true, getIdToken: async () => token,
    transport: async (path, init) => post(new NextRequest(`http://localhost${path}`, { method: init.method, headers: init.headers, body: init.body as string })) });
}
beforeAll(async () => {
  if (!communicationDemoApiEnabled(process.env) || getApps().length) throw new Error("SOLO EMULATORI DEMO");
  vi.stubEnv("FIREBASE_ADMIN_CLIENT_EMAIL", `synthetic@${DEMO_PROJECT}.iam.gserviceaccount.com`);
  vi.stubEnv("FIREBASE_ADMIN_PRIVATE_KEY", generateKeyPairSync("rsa", { modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } }).privateKey);
  db = (await import("../src/lib/firebaseAdmin")).adminDb;
  if (Reflect.get(db, "projectId") !== DEMO_PROJECT) throw new Error("Invalid project");
  expect(await db.listCollections()).toHaveLength(0);
  post = (await import("../app/api/admin/communications/route")).POST;
  const admin = await signUp("comm-admin"), ordinary = await signUp("comm-user");
  token = admin.idToken; ordinaryToken = ordinary.idToken; ordinaryUid = ordinary.localId;
  const batch = db.batch();
  batch.set(db.doc(`admins/${admin.localId}`), { active: true });
  batch.set(db.doc(`seasons/${seasonId}`), { synthetic: true, status: "active" });
  batch.set(db.doc(`players/${playerId}`), { firstName: "Demo", lastName: "Player", synthetic: true });
  batch.set(db.doc("teams/demo-team"), { name: "Demo Team" });
  batch.set(db.doc("teams/away-team"), { name: "Away" });
  await batch.commit();
});
afterAll(async () => {
  try { if (db) await db.terminate(); } finally { if (db) for (const app of getApps()) await deleteApp(app); vi.unstubAllEnvs(); }
});
describe("Authenticated communication API and client round trips", () => {
  it("rejects non-demo runtime, missing token, invalid token and ordinary/inactive users", async () => {
    const previous = process.env.NODE_ENV;
    try { vi.stubEnv("NODE_ENV", "production"); expect((await call({ ...target, action: "read" })).status).toBe(404); }
    finally { vi.stubEnv("NODE_ENV", previous); }
    expect((await call({ ...target, action: "read" })).status).toBe(401);
    expect((await call({ ...target, action: "read" }, "invalid-token")).status).toBe(401);
    expect((await call({ ...target, action: "read" }, ordinaryToken)).status).toBe(403);
    await db.doc(`admins/${ordinaryUid}`).set({ active: false });
    expect((await call({ ...target, action: "read" }, ordinaryToken)).status).toBe(403);
  });
  it("rejects oversized bodies, invalid references, missing versions and arbitrary FS draft writes", async () => {
    expect((await call({ ...target, action: "draft", content, padding: "x".repeat(270000) }, token)).status).toBe(413);
    expect((await call({ ...target, action: "draft", content }, token)).status).toBe(400);
    expect((await call({ ...target, action: "draft", expectedVersion: null, content: { ...content, judgeSanctions: [{ ...sanction, playerId: "../unsafe" }] } }, token)).status).toBe(400);
    expect((await call({ ...target, phase: "finalStage", action: "draft", expectedVersion: null, content }, token)).status).toBe(400);
    expect((await db.collection("officialCommunications").get()).empty).toBe(true);
  });
  it("round trips a revision-bound regular draft, edited publication and explicit retraction", async () => {
    const editor = client();
    expect(await editor.read<OfficialCommunication>(target)).toEqual({ version: null, communication: null });
    const first = await editor.mutate<OfficialCommunication>({ ...target, action: "draft", expectedVersion: null, content });
    expect(first.version).toBeTruthy(); expect(first.communication?.status).toBe("draft");
    const published = await editor.mutate<OfficialCommunication>({ ...target, action: "publish", expectedVersion: first.version,
      content: { ...content, title: "Edited title", judgeSanctions: [{ ...sanction, suspensionMatches: 3 }] } });
    expect(published.communication).toMatchObject({ title: "Edited title", status: "published" });
    expect((await db.doc(`disciplinarySuspensions/judge-${seasonId}-mw1-${sanction.id}`).get()).get("remainingMatches")).toBe(3);
    const retracted = await editor.mutate<OfficialCommunication>({ ...target, action: "unpublish", expectedVersion: published.version });
    expect(retracted.communication?.status).toBe("draft");
    expect((await db.doc(`disciplinarySuspensions/judge-${seasonId}-mw1-${sanction.id}`).get()).get("remainingMatches")).toBe(3);
  });
  it("rejects stale versions and mutex-held writes without retry or overwritten content", async () => {
    const current = await client().read<OfficialCommunication>(target);
    const stale = await call({ ...target, action: "draft", expectedVersion: null, content }, token);
    expect(stale.status).toBe(409); expect(await stale.json()).toEqual({ error: "COMM_STALE" });
    const lock = db.doc("playerMergeLocks/global"); await lock.set({ synthetic: true });
    try { expect((await call({ ...target, action: "draft", expectedVersion: current.version, content }, token)).status).toBe(409); }
    finally { await lock.delete(); }
    expect((await client().read<OfficialCommunication>(target)).version).toBe(current.version);
    expect((await client().read<OfficialCommunication>(target)).communication?.title).toBe("Edited title");
  });
  it("generates and publishes Final Stage via authoritative data, not client cards", async () => {
    const matchId = "api-fs-match", fs = { ...target, phase: "finalStage" as const };
    await db.doc(`finalStageMatches/${matchId}`).set({ seasonId, finalStageWeek: 1, homeTeamId: "demo-team", awayTeamId: "away-team", status: "played", date: "2026-01-05", time: "21:00" });
    await db.doc(`finalStageMatchReports/${matchId}`).set({ seasonId, matchId, status: "published", data: { performances: { demo: { playerId, teamId: "demo-team", yellowCards: 1, redCards: 0, directRedCards: 0 } } } });
    expect((await call({ ...fs, action: "generate", expectedVersion: null, content }, token)).status).toBe(400);
    const editor = client();
    const generated = await editor.mutate<FinalStageOfficialCommunication>({ ...fs, action: "generate", expectedVersion: null });
    expect(generated.communication).toMatchObject({ phase: "finalStage", finalStageWeek: 1, status: "draft" });
    expect((await db.doc(`disciplinaryRecords/${seasonId}-${playerId}`).get()).get("seasonYellowCards")).toBe(1);
    const published = await editor.mutate<FinalStageOfficialCommunication>({ ...fs, action: "publish", expectedVersion: generated.version });
    expect(published.communication?.status).toBe("published");
  });
  it("round trips ordinary ID shapes only within synthetic seasons on the demo project", async () => {
    const season = "ordinary-season-2026", player = "ordinary-player-2026";
    const ordinary = { seasonId: season, week: 1, phase: "regular" as const };
    const batch = db.batch();
    batch.set(db.doc(`seasons/${season}`), { synthetic: true, status: "active" });
    batch.set(db.doc(`players/${player}`), { firstName: "Ordinary", lastName: "Demo" });
    batch.set(db.doc("seasons/non-synthetic-season"), { status: "active" });
    await batch.commit();
    const editor = client();
    const draft = await editor.mutate<OfficialCommunication>({ ...ordinary, action: "draft", expectedVersion: null,
      content: { ...content, judgeSanctions: [{ ...sanction, playerId: player }] } });
    const published = await editor.mutate<OfficialCommunication>({ ...ordinary, action: "publish", expectedVersion: draft.version });
    expect(published.communication?.judgeSanctions[0].playerId).toBe(player);
    expect((await db.doc(`disciplinarySuspensions/judge-${season}-mw1-${sanction.id}`).get()).get("playerId")).toBe(player);
    const denied = await call({ ...ordinary, seasonId: "non-synthetic-season", action: "draft", expectedVersion: null, content }, token);
    expect(denied.status).toBe(409);
    expect((await db.doc("officialCommunications/non-synthetic-season-mw1").get()).exists).toBe(false);
    // Realistic ID shapes through the Final Stage generation/parse/response path.
    const fsSeason = "ordinary-final-stage-2026", match = "ordinary-match-2026";
    await db.doc(`seasons/${fsSeason}`).set({ synthetic: true, status: "active", regularSeasonClosed: true, finalStageClosed: false });
    await db.doc("teams/demo-team").set({ name: "Demo Team" });
    await db.doc(`finalStageMatches/${match}`).set({ seasonId: fsSeason, finalStageWeek: 1, homeTeamId: "demo-team", awayTeamId: "away-team", status: "played", date: "2026-01-05", time: "21:00" });
    await db.doc(`finalStageMatchReports/${match}`).set({ seasonId: fsSeason, matchId: match, status: "published", data: { performances: { demo: { playerId: player, teamId: "demo-team", yellowCards: 1, redCards: 0, directRedCards: 0 } } } });
    const fsTarget = { seasonId: fsSeason, week: 1, phase: "finalStage" as const };
    const fs = await editor.mutate<FinalStageOfficialCommunication>({ ...fsTarget, action: "generate", expectedVersion: null });
    expect(fs.communication?.status).toBe("draft");
    expect((await db.doc(`disciplinaryRecords/${fsSeason}-${player}`).get()).get("seasonYellowCards")).toBe(1);
    expect((await editor.mutate<FinalStageOfficialCommunication>({ ...fsTarget, action: "publish", expectedVersion: fs.version })).communication?.status).toBe("published");
  });
  it("local development UI refuses to mutate an existing Shadow namespace", async () => {
    const overrides = { NODE_ENV: "development", NEXT_PUBLIC_FIREBASE_PROJECT_ID: DEMO_PROJECT, NEXT_PUBLIC_USE_FIREBASE_EMULATORS: "true",
      LUDI_FINAL_STAGE_LOCAL_UI: "true", LUDI_PLAYER_MERGE_V3_I5_DEMO: "false" };
    const previous = Object.fromEntries(Object.keys(overrides).map(key => [key, process.env[key]]));
    const localTarget = { ...target, week: 2 };
    try {
      for (const [key, value] of Object.entries(overrides)) vi.stubEnv(key, value);
      expect(communicationDemoApiEnabled(process.env)).toBe(true);
      const denied = await call({ ...localTarget, action: "draft", expectedVersion: null, content }, token);
      expect(denied.status).toBe(409); expect(await denied.json()).toEqual({ error: "COMM_SHADOW_STATE_PRESENT" });
      expect((await db.doc(`officialCommunications/${seasonId}-mw2`).get()).exists).toBe(false);
    } finally { for (const [key, value] of Object.entries(previous)) vi.stubEnv(key, value); }
  });
});
