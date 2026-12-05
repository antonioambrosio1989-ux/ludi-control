import { describe, expect, it } from "vitest";
import { productionMergePreviewAllowed } from "@/src/services/player/playerMergeProductionPreview";
const env: NodeJS.ProcessEnv = {
  NODE_ENV:"production", VERCEL:"1", VERCEL_ENV:"production",
  VERCEL_PROJECT_ID:"prj_q1QKSwMDEyzwKoDys0P7Gch3s7Mh",
  LUDI_PLAYER_MERGE_PRODUCTION_PREVIEW:"true", LUDI_PLAYER_MERGE_ENABLED:"false",
  FIREBASE_ADMIN_PROJECT_ID:"ludi-os", NEXT_PUBLIC_FIREBASE_PROJECT_ID:"ludi-os",
};
const db = {projectId:"ludi-os",databaseId:"default"};
describe("R6.1B read-only production gate", () => {
  it("requires the exact production context", () => expect(productionMergePreviewAllowed(env, db)).toBe(true));
  it.each(Object.keys(env))("fails closed without %s", key => {
    const altered = {...env}; delete altered[key];
    expect(productionMergePreviewAllowed(altered, db)).toBe(false);
  });
  it.each([
    ["NODE_ENV","test"], ["VERCEL_ENV","preview"], ["VERCEL_TARGET_ENV","preview"],
    ["VERCEL_PROJECT_ID","other"], ["LUDI_PLAYER_MERGE_ENABLED","true"],
    ["FIRESTORE_EMULATOR_HOST","127.0.0.1:8188"], ["FIREBASE_AUTH_EMULATOR_HOST","127.0.0.1:9099"],
    ["NEXT_PUBLIC_USE_FIREBASE_EMULATORS","true"], ["LUDI_PLAYER_MERGE_V3_DEMO","true"],
    ["LUDI_PLAYER_MERGE_V3_I5_DEMO","true"], ["LUDI_FINAL_STAGE_LOCAL_UI","true"],
    ["LUDI_FINAL_STAGE_CUTOVER_DEMO","true"], ["GCLOUD_PROJECT","other"], ["GOOGLE_CLOUD_PROJECT","other"],
    ["FIREBASE_ADMIN_PROJECT_ID","other"], ["NEXT_PUBLIC_FIREBASE_PROJECT_ID","other"],
  ])("rejects %s=%s", (key,value) => expect(productionMergePreviewAllowed({...env,[key]:value},db)).toBe(false));
  it("rejects wrong or missing database/project", () => {
    for (const wrong of [{}, {...db,databaseId:"(default)"}, {...db,projectId:"other"}])
      expect(productionMergePreviewAllowed(env,wrong)).toBe(false);
  });
});
