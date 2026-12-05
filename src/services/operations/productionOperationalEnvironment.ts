// R5.5D: independent, opt-in gate for normal administrative operations.
// This module must never authorize player merge, restore, deletion or shadow indexing.
export const OPERATIONAL_PROJECT = "ludi-os";
export const OPERATIONAL_DATABASE = "default";
export type OperationalMode = "demo" | "production";
const documentId = /^[A-Za-z0-9_-]{1,180}$/;

export function productionOperationalApiEnabled(env: NodeJS.ProcessEnv): boolean {
  return env.NODE_ENV === "production" && env.VERCEL_ENV === "production" &&
    (!env.VERCEL_TARGET_ENV || env.VERCEL_TARGET_ENV === "production") &&
    env.LUDI_OPERATIONAL_API_WRITES_ENABLED === "true" &&
    env.FIREBASE_ADMIN_PROJECT_ID === OPERATIONAL_PROJECT &&
    env.NEXT_PUBLIC_FIREBASE_PROJECT_ID === OPERATIONAL_PROJECT &&
    (!env.GCLOUD_PROJECT || env.GCLOUD_PROJECT === OPERATIONAL_PROJECT) &&
    (!env.GOOGLE_CLOUD_PROJECT || env.GOOGLE_CLOUD_PROJECT === OPERATIONAL_PROJECT) &&
    !env.FIRESTORE_EMULATOR_HOST && !env.FIREBASE_AUTH_EMULATOR_HOST &&
    env.NEXT_PUBLIC_USE_FIREBASE_EMULATORS !== "true" &&
    env.LUDI_PLAYER_MERGE_V3_DEMO !== "true" && env.LUDI_PLAYER_MERGE_V3_I5_DEMO !== "true" &&
    env.LUDI_FINAL_STAGE_LOCAL_UI !== "true" && env.LUDI_FINAL_STAGE_CUTOVER_DEMO !== "true";
}

// Only the explicitly named database is eligible. No default-database fallback.
export function assertProductionOperationalDb(db: object, env: NodeJS.ProcessEnv): void {
  if (!productionOperationalApiEnabled(env) || Reflect.get(db, "projectId") !== OPERATIONAL_PROJECT ||
      Reflect.get(db, "databaseId") !== OPERATIONAL_DATABASE) throw new Error("OPERATIONAL_API_DISABLED");
}

// Keep demo fixtures and ordinary seasons separated even if an ID looks ordinary.
export function operationalSeasonIdentityAllowed(mode: OperationalMode, synthetic: unknown): boolean {
  return mode === "demo" ? synthetic === true : synthetic === undefined || synthetic === false;
}

export function productionSeasonCompetitionId(value: unknown): string {
  if (typeof value !== "string" || !documentId.test(value)) throw new Error("OPERATIONAL_COMPETITION_REQUIRED");
  return value;
}

export function productionPlayerCompetitionMatches(value: unknown, competitionId: string): boolean {
  return typeof value === "string" && value === competitionId;
}

// Client admission is not authorization. The server independently checks its flag,
// runtime, named database and authenticated administrator on every request.
export function productionOperationalClientEnabled(nodeEnv: string | undefined, projectId: string | undefined, emulator: string | undefined): boolean {
  return nodeEnv === "production" && projectId === OPERATIONAL_PROJECT && emulator !== "true";
}
