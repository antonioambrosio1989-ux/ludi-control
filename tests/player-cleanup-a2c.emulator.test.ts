import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { initializeApp, deleteApp, type App } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { NextRequest } from "next/server";
import { POST as brief } from "../app/api/admin/operations/assistant/route";
import { DELETE as removeUser } from "../app/api/admin/users/email-verification/route";
import { PLAYER_WRITE_MUTEX, PLAYER_WRITE_LEASES, assertExclusivePlayerWriteAvailable } from "../src/server/player/PlayerWriteCoordination";
let app: App;
let db: Firestore;
const mocks = vi.hoisted(() => ({ ai: vi.fn(), getUser: vi.fn(), deleteUser: vi.fn(), overview: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("openai", () => ({ default: class { responses = { create: mocks.ai }; } }));
vi.mock("@/src/lib/firebaseAdmin", () => ({ get adminDb() { return db; },
  adminAuth: { verifyIdToken: async (token: string) => {
    if (token !== "alice") throw Error("INVALID_TOKEN");
    return { uid: token };
  }, getUser: mocks.getUser, deleteUser: mocks.deleteUser }
}));
vi.mock("@/src/lib/apiRateLimit", () => ({ enforceUserApiRateLimit: async () => null }));
vi.mock("@/src/server/operations/OperationalOverviewServer", () => ({ getOperationalOverview: mocks.overview }));
const request = (method: string, body: object, token = "alice") => new NextRequest("http://localhost/api/demo", {
  method, headers: { authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify(body)
});
const lock = () => db.doc(PLAYER_WRITE_MUTEX);
const leases = () => db.collection(PLAYER_WRITE_LEASES);
const briefRef = () => db.doc("adminOperationalBriefs/alice");
const userRef = () => db.doc("users/bob");
const adminRef = () => db.doc("admins/bob");
const originalKey = process.env.OPENAI_API_KEY;
const originalModel = process.env.OPENAI_OPERATIONS_MODEL;
beforeAll(async () => {
  if (process.env.GCLOUD_PROJECT !== "demo-ludi-player-merge-v3" ||
      process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:8188" ||
      process.env.FIREBASE_AUTH_EMULATOR_HOST !== "127.0.0.1:9198" ||
      process.env.NODE_ENV !== "test") throw Error("A2C DEMO ONLY");
  app = initializeApp({ projectId: "demo-ludi-player-merge-v3" }, "cleanup-a2c");
  db = getFirestore(app, "default");
  expect(await db.listCollections()).toHaveLength(0);
  await db.doc("admins/alice").create({ active: true });
  await userRef().create({ name: "Synthetic" });
  await adminRef().create({ active: false });
  process.env.OPENAI_API_KEY = "synthetic-not-a-key";
  process.env.OPENAI_OPERATIONS_MODEL = "synthetic";
  mocks.overview.mockResolvedValue({ serverNowMs: Date.now(), tasks: [], suggestions: [], connections: [], sportingError: null });
  mocks.getUser.mockResolvedValue({ uid: "bob", emailVerified: false });
  mocks.ai.mockResolvedValue({ output_text: "Demo" });
  mocks.deleteUser.mockResolvedValue(undefined);
});
afterAll(async () => {
  if (originalKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = originalKey;
  if (originalModel === undefined) delete process.env.OPENAI_OPERATIONS_MODEL; else process.env.OPENAI_OPERATIONS_MODEL = originalModel;
  if (db) await db.terminate();
  if (app) await deleteApp(app);
});
async function busy(response: Response) {
  expect(response.status).toBe(503);
  expect((await response.json()).code).toBe("PLAYER_MERGE_BUSY");
  expect(response.headers.get("Retry-After")).toBe("30");
}
async function assertExclusiveBlocked() {
  expect((await leases().get()).size).toBeGreaterThan(0);
  await expect(db.runTransaction(async tx => {
    await assertExclusivePlayerWriteAvailable(db, tx);
    tx.create(lock(), { token: "not-allowed" });
  })).rejects.toThrow("Automatismi in corso");
  expect((await lock().get()).exists).toBe(false);
}
test("maintenance blocks admin writes before external calls; auth and read data unchanged", async () => {
  await lock().create({ token: "demo" });
  try {
    expect((await brief(request("POST", { question: "Demo question" }, "bad"))).status).toBe(401);
    expect((await removeUser(request("DELETE", { uid: "bob" }, "bad")))?.status).toBe(401);
    await busy(await brief(request("POST", { question: "Demo question" })));
    await busy((await removeUser(request("DELETE", { uid: "bob" })))!);
    expect(mocks.overview).not.toHaveBeenCalled();
    expect(mocks.ai).not.toHaveBeenCalled();
    expect(mocks.getUser).not.toHaveBeenCalled();
    expect(mocks.deleteUser).not.toHaveBeenCalled();
    expect((await briefRef().get()).exists).toBe(false);
    expect((await userRef().get()).exists).toBe(true);
    expect((await adminRef().get()).exists).toBe(true);
  } finally { await lock().delete(); }
});
test("assistant holds lease across model call and save; releases after normal error", async () => {
  let entered!: () => void, resume!: () => void;
  const waiting = new Promise<void>(r => { entered = r; });
  const pause = new Promise<void>(r => { resume = r; });
  mocks.ai.mockImplementationOnce(async () => { entered(); await pause; return { output_text: "Demo answer" }; });
  const running = brief(request("POST", { question: "Demo question" }));
  try {
    await Promise.race([waiting, running.then(() => { throw Error("AI did not pause"); })]);
    await assertExclusiveBlocked();
    expect((await briefRef().get()).exists).toBe(false);
  } finally { resume(); }
  expect((await running).status).toBe(200);
  expect((await briefRef().get()).get("answer")).toBe("Demo answer");
  expect((await leases().get()).empty).toBe(true);
  mocks.ai.mockRejectedValueOnce(Error("synthetic API failure"));
  expect((await brief(request("POST", { question: "Another demo" }))).status).toBe(503);
  expect((await leases().get()).empty).toBe(true);
});
test("user deletion preserves restrictions, holds lease through Auth and atomic Firestore commit", async () => {
  expect((await removeUser(request("DELETE", { uid: "alice" })))?.status).toBe(409);
  mocks.getUser.mockResolvedValueOnce({ uid: "bob", emailVerified: true });
  expect((await removeUser(request("DELETE", { uid: "bob" })))?.status).toBe(409);
  await adminRef().update({ active: true });
  expect((await removeUser(request("DELETE", { uid: "bob" })))?.status).toBe(409);
  expect(mocks.deleteUser).not.toHaveBeenCalled();
  await adminRef().update({ active: false });
  mocks.deleteUser.mockRejectedValueOnce(Error("synthetic auth failure"));
  expect((await removeUser(request("DELETE", { uid: "bob" })))?.status).toBe(500);
  expect((await userRef().get()).exists).toBe(true);
  expect((await leases().get()).empty).toBe(true);
  let entered!: () => void, resume!: () => void;
  const waiting = new Promise<void>(r => { entered = r; });
  const pause = new Promise<void>(r => { resume = r; });
  mocks.deleteUser.mockImplementationOnce(async () => { entered(); await pause; });
  const running = removeUser(request("DELETE", { uid: "bob" }));
  try {
    await Promise.race([waiting, running.then(() => { throw Error("Auth did not pause"); })]);
    await assertExclusiveBlocked();
    expect((await userRef().get()).exists).toBe(true);
    expect((await adminRef().get()).exists).toBe(true);
  } finally { resume(); }
  expect((await running)?.status).toBe(200);
  expect((await userRef().get()).exists).toBe(false);
  expect((await adminRef().get()).exists).toBe(false);
  expect((await leases().get()).empty).toBe(true);
});
