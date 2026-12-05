import { canApplyMergeInDemo, DEMO_PROJECT } from "../player/playerMergeSafety";
import { productionOperationalApiEnabled } from "../operations/productionOperationalEnvironment";

// The local UI and demo boundaries remain strictly isolated.
export function finalStageLocalUiEnabled(env: NodeJS.ProcessEnv): boolean {
  return env.NODE_ENV === "development" && env.LUDI_FINAL_STAGE_LOCAL_UI === "true" &&
    env.GCLOUD_PROJECT === DEMO_PROJECT && env.GOOGLE_CLOUD_PROJECT === DEMO_PROJECT &&
    env.FIREBASE_ADMIN_PROJECT_ID === DEMO_PROJECT &&
    env.NEXT_PUBLIC_FIREBASE_PROJECT_ID === DEMO_PROJECT &&
    env.NEXT_PUBLIC_USE_FIREBASE_EMULATORS === "true" &&
    env.FIRESTORE_EMULATOR_HOST === "127.0.0.1:8080" &&
    env.FIREBASE_AUTH_EMULATOR_HOST === "127.0.0.1:9099" &&
    env.LUDI_PLAYER_MERGE_ENABLED === "true" && env.LUDI_PLAYER_MERGE_V3_DEMO === "true" &&
    env.LUDI_PLAYER_MERGE_V3_I5_DEMO !== "true";
}

export function finalStageDemoApiEnabled(env: NodeJS.ProcessEnv): boolean {
  if (env.NODE_ENV !== "test" && env.NODE_ENV !== "development") return false;
  return finalStageLocalUiEnabled(env) || (
    env.GCLOUD_PROJECT === DEMO_PROJECT && env.FIREBASE_ADMIN_PROJECT_ID === DEMO_PROJECT &&
    canApplyMergeInDemo(env, DEMO_PROJECT) &&
    /^(127\.0\.0\.1|localhost):\d+$/.test(env.FIREBASE_AUTH_EMULATOR_HOST ?? "")
  );
}

// The production opt-in is separate from the demo-only merge guard.
export function finalStageOperationalApiEnabled(env: NodeJS.ProcessEnv): boolean {
  return finalStageDemoApiEnabled(env) || productionOperationalApiEnabled(env);
}
