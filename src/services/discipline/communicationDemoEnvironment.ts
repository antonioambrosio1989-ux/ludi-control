import { finalStageDemoApiEnabled, finalStageLocalUiEnabled } from "../final-stage/finalStageRosterEnvironment";
import { DEMO_PROJECT } from "../player/playerMergeSafety";
import { SHADOW_REVISION_PATH, SHADOW_ROWS } from "../player/playerMergeShadowIndex";
import type { Firestore, Transaction } from "firebase-admin/firestore";

export function communicationDemoApiEnabled(env: NodeJS.ProcessEnv): boolean {
  return finalStageDemoApiEnabled(env) && env.GCLOUD_PROJECT === DEMO_PROJECT &&
    env.GOOGLE_CLOUD_PROJECT === DEMO_PROJECT && env.FIREBASE_ADMIN_PROJECT_ID === DEMO_PROJECT &&
    /^127\.0\.0\.1:\d+$/.test(env.FIREBASE_AUTH_EMULATOR_HOST ?? "") &&
    /^127\.0\.0\.1:\d+$/.test(env.FIRESTORE_EMULATOR_HOST ?? "");
}
export function assertCommunicationDemo(db: Firestore): void {
  if (!communicationDemoApiEnabled(process.env) || Reflect.get(db, "projectId") !== DEMO_PROJECT) throw new Error("COMM_DEMO_ONLY");
}
export async function assertCommunicationLocalUiShadowAbsent(db: Firestore, tx: Transaction): Promise<void> {
  if (!finalStageLocalUiEnabled(process.env)) return;
  if ((await tx.get(db.doc(SHADOW_REVISION_PATH))).exists || !(await tx.get(db.collection(SHADOW_ROWS).limit(1))).empty)
    throw new Error("COMM_SHADOW_STATE_PRESENT");
}
