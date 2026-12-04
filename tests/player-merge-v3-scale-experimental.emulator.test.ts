import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { initializeApp, deleteApp, type App } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { performance } from "node:perf_hooks";
import {
  compareExperimentalInventory,
  scanExperimentalKnownGroups
} from "@/src/services/player/playerMergeExperimentalInventory";

const projectId = "demo-ludi-player-merge-v3";

let app: App;
let db: Firestore;

const total = 10000;
const groups = [
  ["players", 1800],
  ["historicalPlayerSeasonStats", 4200],
  ["seasonPlayers", 800],
  ["seasonPlayerKeys", 800],
  ["matchReports", 400],
  ["versions", 800],
  ["matchLineups", 200],
  ["photos", 1000]
] as const;

beforeAll(async () => {
  const local = /^(127\.0\.0\.1|localhost):\d+$/;

  if (
    process.env.GCLOUD_PROJECT !== projectId ||
    !local.test(process.env.FIRESTORE_EMULATOR_HOST || "") ||
    !local.test(process.env.FIREBASE_AUTH_EMULATOR_HOST || "")
  ) {
    throw new Error("SOLO EMULATORI DEMO");
  }

  app = initializeApp({ projectId }, "r44-scale");
  db = getFirestore(app, "default");

  if (Reflect.get(db, "projectId") !== projectId) {
    throw new Error("Progetto SDK non verificato");
  }

  expect(await db.listCollections()).toHaveLength(0);

  const started = performance.now();

  let batch = db.batch();
  let pending = 0;
  let written = 0;

  for (const [group, count] of groups) {
    for (let i = 0; i < count; i++) {
      let path = `${group}/scale-${i}`;

      if (group === "versions") {
        path = `matchReports/scale-${i % 400}/versions/scale-${i}`;
      }

      if (group === "photos") {
        path = `galleryAlbums/missing-${i % 10}/photos/scale-${i}`;
      }

      batch.set(db.doc(path), {
        playerId: `scale-${i % 1800}`,
        seasonId: `season-${i % 6}`,
        synthetic: true,
        goals: i % 5,
        players: [
          { playerId: `scale-${(i + 1) % 1800}`, vote: 7 }
        ]
      });

      pending++;
      written++;

      if (pending === 400) {
        await batch.commit();
        batch = db.batch();
        pending = 0;
      }
    }
  }

  if (pending > 0) await batch.commit();

  expect(written).toBe(total);

  console.log("DATASET", JSON.stringify({
    documents: written,
    seedDurationMs: Math.round(performance.now() - started)
  }));
}, 300000);

afterAll(async () => {
  if (db) await db.terminate();
  if (app) await deleteApp(app);
});

describe("R4.4C.3 scale benchmark", () => {
  it("scans 10000 known documents", async () => {
    const started = performance.now();

    const result = await scanExperimentalKnownGroups(db);

    const durationMs = Math.round(performance.now() - started);

    console.log("SCALE_CANDIDATE", JSON.stringify({
      documents: result.snapshot.size,
      durationMs,
      within45Seconds: durationMs <= 45000,
      authorization: result.authorization
    }));

    expect(result.snapshot.size).toBe(total);
    expect(result.authorization).toBe(false);
  }, 120000);

  it("compares candidate and recursive reference", async () => {
    const started = performance.now();

    const result = await compareExperimentalInventory(db);

    console.log("SCALE_EQUIVALENCE", JSON.stringify({
      ...result,
      totalDurationMs: Math.round(performance.now() - started)
    }));

    expect(result).toMatchObject({
      referenceCount: total,
      candidateCount: total,
      missing: 0,
      extra: 0,
      changed: 0,
      equivalent: true,
      authorization: false
    });
  }, 180000);
});