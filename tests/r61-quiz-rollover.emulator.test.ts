import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Firestore } from "firebase-admin/firestore";
import type { App } from "firebase-admin/app";

// Real route and transactions; only the expensive question generator and the
// attempt scoring service are replaced by test doubles. Never use live credentials.
const projectId = "demo-ludi-r61-quiz-rollover";
const secret = "r61-quiz-rollover-test-only";
const scheduledAt = "2026-12-04T01:00:00.000Z";
let db: Firestore;
let app: App;
let post: typeof import("@/app/api/internal/games/quiz/weekly-rollover/route").POST;
const mocks = vi.hoisted(() => ({ finalize: vi.fn(), generate: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/src/lib/firebaseAdmin", () => ({ get adminDb() { return db; } }));
vi.mock("@/src/server/games/quiz/GamesQuizServer", () => ({ finalizeWeeklyAttempt: mocks.finalize }));
vi.mock("@/src/server/games/quiz/WeeklyQuizAdminGenerationService", () => ({
  WeeklyQuizAdminGenerationService: { generateWeek: mocks.generate },
}));

beforeAll(async () => {
  if (process.env.GCLOUD_PROJECT !== projectId || process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:8188") {
    throw new Error("EMULATORE QUIZ ISOLATO OBBLIGATORIO");
  }
  vi.stubEnv("QUIZ_AUTOMATION_SECRET", secret);
  const { initializeApp } = await import("firebase-admin/app");
  const { getFirestore } = await import("firebase-admin/firestore");
  app = initializeApp({ projectId }, "r61-quiz-rollover");
  db = getFirestore(app, "default");
  post = (await import("@/app/api/internal/games/quiz/weekly-rollover/route")).POST;
});
afterAll(async () => {
  vi.unstubAllEnvs();
  if (db) await db.terminate();
  if (app) await (await import("firebase-admin/app")).deleteApp(app);
});
async function assertLease() {
  const leases = await db.collection("playerMergeAutomationLocks").get();
  expect(leases.size).toBe(1);
  expect(leases.docs[0].get("kind")).toBe("quiz-rollover");
  expect(leases.docs[0].get("expiresAtMs")).toBeUndefined();
}
async function assertReleased() {
  expect((await db.collection("playerMergeAutomationLocks").get()).empty).toBe(true);
}
beforeEach(async () => {
  // Only test collections of the explicitly checked demo project.
  for (const name of ["playerMergeAutomationLocks", "playerMergeLocks", "gamesSeasons", "gamesGames", "gamesQuizWeeks", "gamesQuizAttempts"]) {
    await db.recursiveDelete(db.collection(name));
  }
  await Promise.all([
    db.doc("gamesSeasons/season").set({ status: "active", startsAt: new Date("2026-09-01T00:00:00Z"), endsAt: new Date("2027-06-30T00:00:00Z") }),
    db.doc("gamesGames/quiz").set({ status: "active", gameType: "quiz" }),
    db.doc("gamesQuizWeeks/expired").set({ status: "published", gameId: "quiz", gamesSeasonId: "season", endsAt: new Date(scheduledAt) }),
    db.doc("gamesQuizWeeks/future").set({ status: "published", gameId: "quiz", gamesSeasonId: "season", endsAt: new Date("2026-12-11T01:00:00Z") }),
    db.doc("gamesQuizAttempts/unfinished").set({ weekId: "expired", status: "in_progress", userId: "user" }),
  ]);
  mocks.finalize.mockReset().mockImplementation(async () => {
    await assertLease();
    expect((await db.doc("gamesQuizWeeks/expired").get()).get("status")).toBe("closed");
    await db.doc("gamesQuizAttempts/unfinished").update({ status: "abandoned" });
  });
  mocks.generate.mockReset().mockImplementation(async () => {
    await assertLease();
    return { generated: { week: { id: "next", weekNumber: 10, status: "published", startsAt: new Date("2026-12-04T09:00:00Z"), endsAt: new Date("2026-12-11T01:00:00Z") } }, alreadyExisted: false };
  });
});
function call(auth = true) {
  return post(new Request("http://localhost/api/internal/games/quiz/weekly-rollover", {
    method: "POST", headers: { "content-type": "application/json", "x-ludi-quiz-automation": auth ? secret : "invalid" },
    body: JSON.stringify({ scheduledAt }),
  }));
}
describe("R6.1A.4 automatic Weekly Quiz rollover", () => {
  it("does not acquire a lease or mutate weeks for unauthorized calls", async () => {
    expect((await call(false)).status).toBe(401);
    await assertReleased();
    expect((await db.doc("gamesQuizWeeks/expired").get()).get("status")).toBe("published");
    expect(mocks.finalize).not.toHaveBeenCalled();
    expect(mocks.generate).not.toHaveBeenCalled();
  });
  it("returns 409 while the merge mutex exists and changes nothing", async () => {
    await db.doc("playerMergeLocks/global").set({ token: "merge", action: "apply" });
    const result = await call();
    expect(result.status).toBe(409);
    expect(await result.json()).toMatchObject({ error: "PLAYER_MERGE_BUSY" });
    await assertReleased();
    expect((await db.doc("gamesQuizWeeks/expired").get()).get("status")).toBe("published");
    expect((await db.doc("gamesQuizAttempts/unfinished").get()).get("status")).toBe("in_progress");
    expect(mocks.finalize).not.toHaveBeenCalled();
    expect(mocks.generate).not.toHaveBeenCalled();
    expect((await db.doc("playerMergeLocks/global").get()).get("token")).toBe("merge");
    await db.doc("playerMergeLocks/global").delete();
    expect((await call()).status).toBe(200);
    await assertReleased();
  });
  it("holds the lease through closure, finalization and generation, then releases it", async () => {
    const result = await call();
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ ok: true, closedWeekIds: ["expired"], finalizedAttempts: 1 });
    expect(mocks.finalize).toHaveBeenCalledOnce();
    expect(mocks.generate).toHaveBeenCalledWith(expect.objectContaining({ gamesSeasonId: "season", gameId: "quiz", publishImmediately: true }));
    expect((await db.doc("gamesQuizWeeks/future").get()).get("status")).toBe("published");
    expect((await db.doc("gamesQuizAttempts/unfinished").get()).get("status")).toBe("abandoned");
    await assertReleased();
  });
  it("releases the lease when no games season is active", async () => {
    await db.doc("gamesSeasons/season").update({ status: "inactive" });
    const response = await call();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, skipped: true });
    expect(mocks.finalize).not.toHaveBeenCalled();
    expect(mocks.generate).not.toHaveBeenCalled();
    await assertReleased();
  });
  it("reports a failed finalization without suppressing new-week generation, then retries it", async () => {
    mocks.finalize.mockRejectedValueOnce(new Error("TEST_FINALIZATION_FAILURE"));
    const first = await call();
    expect(first.status).toBe(500);
    expect(await first.json()).toMatchObject({ error: "WEEKLY_QUIZ_FINALIZATION_INCOMPLETE" });
    expect(mocks.generate).toHaveBeenCalledOnce();
    expect((await db.doc("gamesQuizAttempts/unfinished").get()).get("status")).toBe("in_progress");
    await assertReleased();
    const retry = await call();
    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({ closedWeekIds: ["expired"], finalizedAttempts: 1 });
    expect(mocks.finalize).toHaveBeenCalledTimes(2);
    expect(mocks.generate).toHaveBeenCalledTimes(2);
    expect((await db.doc("gamesQuizAttempts/unfinished").get()).get("status")).toBe("abandoned");
    await assertReleased();
  });
  it("returns a failure, releases the lease and permits retry without finalizing twice", async () => {
    mocks.generate.mockRejectedValueOnce(new Error("TEST_GENERATION_FAILURE"));
    expect((await call()).status).toBe(500);
    await assertReleased();
    const retry = await call();
    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({ closedWeekIds: ["expired"], finalizedAttempts: 0 });
    expect(mocks.finalize).toHaveBeenCalledOnce();
    expect(mocks.generate).toHaveBeenCalledTimes(2);
    await assertReleased();
  });
});
