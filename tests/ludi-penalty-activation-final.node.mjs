import {test} from "node:test";
import assert from "node:assert/strict";
import {penaltyWriteMode} from "../src/server/standings/PenaltyWriteActivation.ts";
const prod={LUDI_STANDINGS_PENALTIES_ENABLED:"1",VERCEL:"1",VERCEL_ENV:"production",NODE_ENV:"production",FIREBASE_ADMIN_PROJECT_ID:"ludi-os"};
test("default disabilitato; flag esplicito solo in produzione",()=>{
 assert.equal(penaltyWriteMode({}),"disabled");
 assert.equal(penaltyWriteMode({...prod,LUDI_STANDINGS_PENALTIES_ENABLED:undefined}),"disabled");
 assert.equal(penaltyWriteMode(prod),"production");
});
test("preview, progetto errato o esecuzione locale non autorizzati",()=>{
 for(const bad of [{VERCEL_ENV:"preview"},{VERCEL:undefined},{FIREBASE_ADMIN_PROJECT_ID:"other"},{NODE_ENV:"test"},{CLOUD_RUN_JOB:"job"},{LUDI_M03D2_ISOLATED:"1"},{FIRESTORE_EMULATOR_HOST:"127.0.0.1:8080"},{FIREBASE_AUTH_EMULATOR_HOST:"127.0.0.1:9099"}])
  assert.equal(penaltyWriteMode({...prod,...bad}),"disabled");
});
test("emulatore precedente preservato senza flag reale",()=>{
 const demo={LUDI_M03D2_ISOLATED:"1",GCLOUD_PROJECT:"demo-ludi-penalties-m03d2",GOOGLE_CLOUD_PROJECT:"demo-ludi-penalties-m03d2",FIREBASE_ADMIN_PROJECT_ID:"demo-ludi-penalties-m03d2",FIRESTORE_EMULATOR_HOST:"127.0.0.1:18680"};
 assert.equal(penaltyWriteMode(demo),"demo");assert.equal(penaltyWriteMode({...demo,VERCEL:"1"}),"disabled");assert.equal(penaltyWriteMode({...demo,FIRESTORE_EMULATOR_HOST:"localhost:18680"}),"disabled");
});
