import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Firestore } from "firebase-admin/firestore";
import type { App } from "firebase-admin/app";

// Real Quiz service, real Admin SDK transactions, isolated named database.
// No live Firebase config, no authentication/network calls or paid entitlement.
const projectId = "demo-ludi-r61-quiz-rollover";
let db: Firestore;
let app: App;
let quiz: typeof import("@/src/server/games/quiz/GamesQuizServer");
vi.mock("server-only", () => ({}));
vi.mock("@/src/lib/firebaseAdmin", () => ({ get adminDb() { return db; }, adminAuth: {} }));
vi.mock("@/src/server/games/GamesEntitlementServer", () => ({ resolveGameEntitlement: vi.fn() }));

const input = { gameId: "quiz", gamesSeasonId: "season", user: { uid: "user", displayName: "Test User", isAdmin: false } };
const mutex = "playerMergeLocks/global";
async function assertReleased() {
  expect((await db.collection("playerMergeAutomationLocks").get()).empty).toBe(true);
}
beforeAll(async () => {
  if (process.env.GCLOUD_PROJECT !== projectId || process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:8188") {
    throw new Error("EMULATORE QUIZ ISOLATO OBBLIGATORIO");
  }
  const { initializeApp } = await import("firebase-admin/app");
  const { getFirestore } = await import("firebase-admin/firestore");
  app = initializeApp({ projectId }, "r61-quiz-attempts");
  db = getFirestore(app, "default");
  quiz = await import("@/src/server/games/quiz/GamesQuizServer");
});
afterAll(async () => {
  if (db) await db.terminate();
  if (app) await (await import("firebase-admin/app")).deleteApp(app);
});
beforeEach(async () => {
  // Every deletion is scoped to the explicitly checked demo project above.
  for (const name of ["playerMergeAutomationLocks", "playerMergeLocks", "gamesSeasons", "gamesGames", "gamesQuizWeeks", "gamesQuizAttempts", "gamesQuizWeeklyStats", "gamesQuizWeeklyLeaderboards", "gamesQuizSeasonLeaderboards"]) {
    await db.recursiveDelete(db.collection(name));
  }
  const startsAt = new Date(Date.now() - 3_600_000);
  const endsAt = new Date(Date.now() + 3_600_000);
  await Promise.all([
    db.doc("gamesSeasons/season").set({ status: "active", startsAt, endsAt }),
    db.doc("gamesGames/quiz").set({ status: "active", gameType: "quiz", priceCents: 0 }),
    db.doc("gamesQuizWeeks/week").set({ status: "published", gameId: "quiz", gamesSeasonId: "season", startsAt, endsAt, weekNumber: 1 }),
    ...Array.from({ length: 7 }, (_, i) => db.doc(`gamesQuizWeeks/week/questions/q${i + 1}`).set({
      order: i + 1, prompt: `Domanda ${i + 1}`, kind: "multiple_choice", challengeType: "historical", answers: ["A", "B"], correctAnswerIndex: 0, points: 100, explanation: "Test",
    })),
  ]);
});
function answer(attemptId: string, n: number) {
  return quiz.saveWeeklyAnswer({ attemptId, gameId: input.gameId, user: input.user, questionId: `q${n}`, selectedAnswerPosition: 0 });
}
function finish(attemptId: string, requestedStatus: "completed" | "abandoned" = "completed") {
  return quiz.finalizeWeeklyAttempt({ attemptId, gameId: input.gameId, user: input.user, requestedStatus });
}

describe("R6.1A.4 real Weekly Quiz attempt safety", () => {
  it("blocks a new attempt before reading quiz context or writing any attempt/stat", async () => {
    await db.doc(mutex).set({ token: "merge" });
    await expect(quiz.createWeeklyAttempt(input)).rejects.toThrow("PLAYER_MERGE_BUSY");
    expect((await db.collection("gamesQuizAttempts").get()).empty).toBe(true);
    expect((await db.collection("gamesQuizWeeklyStats").get()).empty).toBe(true);
    expect(quiz.getQuizErrorResponse(new Error("PLAYER_MERGE_BUSY")).status).toBe(409);
    await assertReleased();
    expect((await db.doc(mutex).get()).get("token")).toBe("merge");
  });
  it("preserves a live attempt while merge owns the mutex, then resumes without creating another", async () => {
    const started = await quiz.createWeeklyAttempt(input);
    const attemptId = started.attemptId;
    await assertReleased();
    const ref = db.doc(`gamesQuizAttempts/${attemptId}`);
    const before = (await ref.get()).data();
    await db.doc(mutex).set({ token: "merge" });
    await expect(quiz.createWeeklyAttempt(input)).rejects.toThrow("PLAYER_MERGE_BUSY");
    await expect(answer(attemptId, 1)).rejects.toThrow("PLAYER_MERGE_BUSY");
    await expect(finish(attemptId, "abandoned")).rejects.toThrow("PLAYER_MERGE_BUSY");
    expect((await ref.get()).data()).toEqual(before);
    await assertReleased();
    await db.doc(mutex).delete();
    expect(await quiz.createWeeklyAttempt(input)).toMatchObject({ attemptId, resumed: true });
    expect((await db.collection("gamesQuizAttempts").get()).size).toBe(1);
    expect(await answer(attemptId, 1)).toMatchObject({ accepted: true, answeredCount: 1 });
    expect((await finish(attemptId, "abandoned")).response).toMatchObject({ status: "abandoned", score: 100 });
    await assertReleased();
  });
  it("blocks automatic recovery during merge and finalizes exactly once after release", async () => {
    const { attemptId } = await quiz.createWeeklyAttempt(input);
    for (let n = 1; n <= 7; n++) expect((await answer(attemptId, n)).accepted).toBe(true);
    await db.doc(mutex).set({ token: "merge" });
    const recovery = { weekId: "week", gameId: "quiz", user: input.user };
    await expect(quiz.finalizeCompletedInProgressAttempt(recovery)).rejects.toThrow("PLAYER_MERGE_BUSY");
    expect((await db.doc(`gamesQuizAttempts/${attemptId}`).get()).get("status")).toBe("in_progress");
    expect((await db.doc("gamesQuizSeasonLeaderboards/season__quiz/entries/user").get()).exists).toBe(false);
    await assertReleased();
    await db.doc(mutex).delete();
    expect(await quiz.finalizeCompletedInProgressAttempt(recovery)).toMatchObject({ status: "completed", score: 700 });
    expect(await finish(attemptId)).toMatchObject({ alreadyFinalized: true, response: { status: "completed", score: 700 } });
    expect((await db.doc("gamesQuizSeasonLeaderboards/season__quiz/entries/user").get()).data()).toMatchObject({ totalScore: 700, completedWeeks: 1 });
    await assertReleased();
  });
  it("releases its own attempt lease when quiz validation fails", async () => {
    await expect(quiz.createWeeklyAttempt({ ...input, gamesSeasonId: "" })).rejects.toThrow("Configurazione Quiz non valida");
    await assertReleased();
    expect((await db.collection("gamesQuizAttempts").get()).empty).toBe(true);
  });
});
