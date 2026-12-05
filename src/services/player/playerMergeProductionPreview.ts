// R6.1B: production read-only readiness. Never use this gate for mutation.
export function productionMergePreviewAllowed(env: NodeJS.ProcessEnv, db: object): boolean {
  return env.NODE_ENV === "production" && env.VERCEL === "1" &&
    env.VERCEL_ENV === "production" &&
    (!env.VERCEL_TARGET_ENV || env.VERCEL_TARGET_ENV === "production") &&
    env.VERCEL_PROJECT_ID === "prj_q1QKSwMDEyzwKoDys0P7Gch3s7Mh" &&
    env.LUDI_PLAYER_MERGE_PRODUCTION_PREVIEW === "true" &&
    env.LUDI_PLAYER_MERGE_ENABLED === "false" &&
    env.FIREBASE_ADMIN_PROJECT_ID === "ludi-os" &&
    env.NEXT_PUBLIC_FIREBASE_PROJECT_ID === "ludi-os" &&
    (!env.GCLOUD_PROJECT || env.GCLOUD_PROJECT === "ludi-os") &&
    (!env.GOOGLE_CLOUD_PROJECT || env.GOOGLE_CLOUD_PROJECT === "ludi-os") &&
    !env.FIRESTORE_EMULATOR_HOST && !env.FIREBASE_AUTH_EMULATOR_HOST &&
    env.NEXT_PUBLIC_USE_FIREBASE_EMULATORS !== "true" &&
    env.LUDI_PLAYER_MERGE_V3_DEMO !== "true" &&
    env.LUDI_PLAYER_MERGE_V3_I5_DEMO !== "true" &&
    env.LUDI_FINAL_STAGE_LOCAL_UI !== "true" &&
    env.LUDI_FINAL_STAGE_CUTOVER_DEMO !== "true" &&
    Reflect.get(db, "projectId") === "ludi-os" && Reflect.get(db, "databaseId") === "default";
}
