/** Server-only activation of the already tested versioned penalty registry.
 * Default-off, never enabled in a Vercel preview or an emulator by production flags.
 */
type Environment=Readonly<Record<string,string|undefined>>;
export function penaltyWriteMode(env:Environment):"disabled"|"demo"|"production"{
 const demo="demo-ludi-penalties-m03d2";
 if(env.LUDI_M03D2_ISOLATED==="1"&&env.GCLOUD_PROJECT===demo&&
   env.GOOGLE_CLOUD_PROJECT===demo&&env.FIREBASE_ADMIN_PROJECT_ID===demo&&
   env.FIRESTORE_EMULATOR_HOST==="127.0.0.1:18680"&&!env.VERCEL&&!env.VERCEL_ENV&&!env.CLOUD_RUN_JOB)
  return "demo";
 if(env.LUDI_STANDINGS_PENALTIES_ENABLED==="1"&&env.VERCEL==="1"&&
   env.VERCEL_ENV==="production"&&env.NODE_ENV==="production"&&
   env.FIREBASE_ADMIN_PROJECT_ID==="ludi-os"&&!env.FIRESTORE_EMULATOR_HOST&&
   !env.FIREBASE_AUTH_EMULATOR_HOST&&!env.LUDI_M03D2_ISOLATED&&!env.CLOUD_RUN_JOB)
  return "production";
 return "disabled";
}
