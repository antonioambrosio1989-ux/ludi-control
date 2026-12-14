/** Isolated local demo write gate. Never accepts production or a Vercel deployment. */
export function calendarApplyEmulatorEnabled(env: Readonly<Record<string, string | undefined>>): boolean {
  const local = (value: string | undefined) => {
    const m = /^(127\.0\.0\.1|localhost):(\d{1,5})$/.exec(value ?? "");
    return !!m && Number(m[2]) > 0 && Number(m[2]) <= 65535;
  };
  const project = env.FIREBASE_ADMIN_PROJECT_ID;
  return env.LUDI_CALENDAR_REORGANIZATION_EMULATOR_WRITE === "1" &&
    (env.NODE_ENV === "development" || env.NODE_ENV === "test") &&
    !env.VERCEL && !env.VERCEL_ENV &&
    !!project && /^demo-[a-z0-9-]+$/.test(project) &&
    env.GCLOUD_PROJECT === project &&
    (!env.GOOGLE_CLOUD_PROJECT || env.GOOGLE_CLOUD_PROJECT === project) &&
    env.NEXT_PUBLIC_FIREBASE_PROJECT_ID === project &&
    env.NEXT_PUBLIC_USE_FIREBASE_EMULATORS === "true" &&
    local(env.FIRESTORE_EMULATOR_HOST) && local(env.FIREBASE_AUTH_EMULATOR_HOST);
}


export const CALENDAR_PRODUCTION_PROJECT = "ludi-os";
export const CALENDAR_DATABASE = "default";
export const CALENDAR_PRODUCTION_FLAG = "LUDI_CALENDAR_REORGANIZATION_PRODUCTION_WRITE";
type CalendarEnvironment = Readonly<Record<string, string | undefined>>;

/** FINAL.2: a separate, server-only opt-in. The absence of the flag always denies production writes. */
export function calendarApplyProductionEnabled(env: CalendarEnvironment): boolean {
  const project = CALENDAR_PRODUCTION_PROJECT;
  return env[CALENDAR_PRODUCTION_FLAG] === "1" &&
    env.NODE_ENV === "production" && env.VERCEL === "1" && env.VERCEL_ENV === "production" &&
    (!env.VERCEL_TARGET_ENV || env.VERCEL_TARGET_ENV === "production") &&
    env.FIREBASE_ADMIN_PROJECT_ID === project && env.NEXT_PUBLIC_FIREBASE_PROJECT_ID === project &&
    (!env.GCLOUD_PROJECT || env.GCLOUD_PROJECT === project) &&
    (!env.GOOGLE_CLOUD_PROJECT || env.GOOGLE_CLOUD_PROJECT === project) &&
    !env.FIRESTORE_EMULATOR_HOST && !env.FIREBASE_AUTH_EMULATOR_HOST && !env.FIREBASE_EMULATOR_HUB &&
    (env.NEXT_PUBLIC_USE_FIREBASE_EMULATORS === undefined || env.NEXT_PUBLIC_USE_FIREBASE_EMULATORS === "false") &&
    !env.LUDI_C4_ISOLATED && env.LUDI_CALENDAR_REORGANIZATION_EMULATOR_WRITE !== "1" &&
    env.LUDI_PLAYER_MERGE_V3_DEMO !== "true" && env.LUDI_PLAYER_MERGE_V3_I5_DEMO !== "true" &&
    env.LUDI_FINAL_STAGE_LOCAL_UI !== "true" && env.LUDI_FINAL_STAGE_CUTOVER_DEMO !== "true";
}

/** Bind the gate to the actual SDK instance, not just environment variables.
 * The route and the transaction adapter both call this; neither accepts a client-supplied mode.
 * `default` is the named Ludi database, distinct from `(default)`.
 */
export function calendarApplyWriteEnabled(env: CalendarEnvironment, db: object): boolean {
  const expectedProject = calendarApplyEmulatorEnabled(env) ? env.FIREBASE_ADMIN_PROJECT_ID :
    calendarApplyProductionEnabled(env) ? CALENDAR_PRODUCTION_PROJECT : undefined;
  if (!expectedProject) return false;
  try {
    return Reflect.get(db, "projectId") === expectedProject && Reflect.get(db, "databaseId") === CALENDAR_DATABASE;
  } catch {
    return false;
  }
}
