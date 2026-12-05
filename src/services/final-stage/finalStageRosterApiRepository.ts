import type { FirebaseApp } from "firebase/app";
import { connectFirestoreEmulator, getFirestore } from "firebase/firestore";
import { createFinalStageRosterReadRepository } from "./finalStageRosterReadRepository";
import { createFinalStageRosterServerCandidateClient } from "./finalStageRosterDemoClient";

const DEMO_PROJECT = "demo-ludi-player-merge-v3";

type Dependencies = {
  app: FirebaseApp;
  getIdToken: () => Promise<string | null>;
  transport: (path: string, init: RequestInit) => Promise<Response>;
};

// One explicit test-only repository per fresh Firebase client app.
// Connect the named database before any reads. Never import the live Firebase
// singleton, reuse a live repository, or fall back to its direct write methods.
export function createFirebaseFinalStagePlayerApiRepository(deps: Dependencies) {
  const match = /^(127\.0\.0\.1|localhost):(\d+)$/.exec(process.env.FIRESTORE_EMULATOR_HOST ?? "");
  const port = Number(match?.[2]);
  if (process.env.NODE_ENV !== "test" || deps.app.options.projectId !== DEMO_PROJECT ||
      process.env.GCLOUD_PROJECT !== DEMO_PROJECT || process.env.FIREBASE_ADMIN_PROJECT_ID !== DEMO_PROJECT ||
      process.env.LUDI_PLAYER_MERGE_ENABLED !== "true" || process.env.LUDI_PLAYER_MERGE_V3_DEMO !== "true" ||
      !match || !Number.isInteger(port) || port < 1 || port > 65535 ||
      !/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST ?? ""))
    throw new Error("DEMO_ONLY");

  const db = getFirestore(deps.app, "default");
  connectFirestoreEmulator(db, match[1], port);
  const reads = createFinalStageRosterReadRepository(db);
  const writes = createFinalStageRosterServerCandidateClient({
    projectId: DEMO_PROJECT, getIdToken: deps.getIdToken, transport: deps.transport,
  });

  // API update/remove require the displayed identity (not a fresh getById).
  return { ...reads, ...writes };
}
