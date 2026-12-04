import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { initializeApp, deleteApp, type App } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import {
  compareExperimentalInventory,
  scanExperimentalKnownGroups
} from "@/src/services/player/playerMergeExperimentalInventory";

const projectId = "demo-ludi-player-merge-v3";
let app: App;
let db: Firestore;

beforeAll(async () => {
  const local = /^(127\.0\.0\.1|localhost):\d+$/;

  if (
    process.env.GCLOUD_PROJECT !== projectId ||
    !local.test(process.env.FIRESTORE_EMULATOR_HOST || "") ||
    !local.test(process.env.FIREBASE_AUTH_EMULATOR_HOST || "")
  ) {
    throw new Error("SOLO EMULATORI DEMO");
  }

  app = initializeApp({ projectId }, "experimental-inventory-r44");
  db = getFirestore(app, "default");

  if (Reflect.get(db, "projectId") !== projectId) {
    throw new Error("Progetto SDK non verificato");
  }

  expect(await db.listCollections()).toHaveLength(0);

  const batch = db.batch();

  batch.set(db.doc("players/p1"), { name: "Demo 1" });
  batch.set(db.doc("players/p2"), { name: "Demo 2" });
  batch.set(db.doc("seasonPlayers/r1"), {
    playerId: "p1",
    seasonId: "s1"
  });
  batch.set(db.doc("matchReports/m1"), {
    players: [{ playerId: "p1", goals: 2 }]
  });
  batch.set(db.doc("players/missing/versions/v1"), {
    playerId: "p1"
  });
  batch.set(db.doc("matchReports/m1/versions/v2"), {
    playerId: "p2"
  });

  await batch.commit();
}, 120000);

afterAll(async () => {
  if (db) await db.terminate();
  if (app) await deleteApp(app);
});

describe("R4.4C.2B real Firestore inventory", () => {
  it("finds identical documents and values", async () => {
    const result = await compareExperimentalInventory(db);

    console.log("EQUIVALENCE", JSON.stringify(result));

    expect(result).toMatchObject({
      referenceCount: 6,
      candidateCount: 6,
      missing: 0,
      extra: 0,
      changed: 0,
      equivalent: true,
      authorization: false,
      exhaustive: false
    });
  }, 120000);

  it("finds documents below missing ancestors", async () => {
    const result = await scanExperimentalKnownGroups(db);

    expect(result.snapshot.has(
      "players/missing/versions/v1"
    )).toBe(true);

    expect(result.authorization).toBe(false);
  }, 120000);

  it("detects an unknown nested collection", async () => {
    const ref = db.doc(
      "players/anotherMissing/legacyUnknownR44/x"
    );

    await ref.set({ playerId: "p1" });

    try {
      const result = await compareExperimentalInventory(db);

      console.log("UNKNOWN_NESTED", JSON.stringify(result));

      expect(result.equivalent).toBe(false);
      expect(result.missing).toBe(1);
      expect(result.unknownGroups).toContain("legacyUnknownR44");
      expect(result.authorization).toBe(false);
    } finally {
      await ref.delete();
    }
  }, 120000);

  it("rejects unknown root collections", async () => {
    const ref = db.doc("legacyUnknownRootR44/x");

    await ref.set({ playerId: "p1" });

    try {
      await expect(
        scanExperimentalKnownGroups(db)
      ).rejects.toThrow("Unknown root");
    } finally {
      await ref.delete();
    }
  }, 120000);
});