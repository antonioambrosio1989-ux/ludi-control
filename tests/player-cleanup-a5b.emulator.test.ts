import { beforeAll, afterAll, test, expect } from "vitest";
import { initializeApp, deleteApp, type App } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";

const project = "demo-ludi-player-merge-v3";
const database = "default";
const origin = "http://127.0.0.1:8188";
const base = origin + "/v1/projects/" + project + "/databases/" + database + "/documents/";
const player = "cleanup-e4-fixture-a5b-player";
const uidPaths = [
  "playerMergeLocks/global", "playerMergeAutomationLocks/a5b",
  "historicalArchiveLocks/global", "playerMergeTombstones/" + player,
  "playerCleanupAutonomousJobs/a5b",
  "playerCleanupFinalAudits/a5b", "playerCleanupFinalAudits/a5b/backups/0",
  "playerCleanupPublicEpoch/global"
];
let db: Firestore, app: App;
type Identity = { idToken: string; localId: string };
let admin: Identity, ordinary: Identity;
async function signup(label: string): Promise<Identity> {
  const res = await fetch("http://127.0.0.1:9198/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-key", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: label + "@example.invalid", password: "A5B-Synthetic-123!", returnSecureToken: true })
  });
  if (!res.ok) throw Error("AUTH_EMULATOR_SIGNUP_FAILED");
  return await res.json() as Identity;
}
async function request(path: string, method: "GET"|"PATCH"|"DELETE", identity?: Identity) {
  const r = await fetch(base + path, {
    method,
    headers: { ...(identity ? { Authorization: "Bearer " + identity.idToken } : {}), "Content-Type": "application/json" },
    ...(method === "PATCH" ? {body: JSON.stringify({fields:{firstName:{stringValue:"Synthetic test"}}})} : {})
  });
  // Consume the body even on failure. Never print the token.
  await r.text();
  return {status:r.status};
}
beforeAll(async () => {
  if (process.env.NODE_ENV !== "test" ||
      process.env.LUDI_A5B_ISOLATED !== "1" ||
      process.env.GCLOUD_PROJECT !== project ||
      process.env.GOOGLE_CLOUD_PROJECT !== project ||
      process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:8188" ||
      process.env.FIREBASE_AUTH_EMULATOR_HOST !== "127.0.0.1:9198" ||
      process.env.VERCEL || process.env.LUDI_CLEANUP_FINAL_MODE) throw Error("A5B DEMO ONLY");
  app = initializeApp({projectId:project},"cleanup-a5b-rules");
  db = getFirestore(app,database);
  expect(Reflect.get(db,"projectId")).toBe(project);
  expect(Reflect.get(db,"databaseId")).toBe(database);
  expect(await db.listCollections()).toHaveLength(0);
  admin = await signup("a5b-admin");
  ordinary = await signup("a5b-ordinary");
  const batch = db.batch();
  batch.create(db.doc("admins/"+admin.localId),{active:true});
  batch.create(db.doc("players/"+player),{firstName:"Demo",lastName:"A5B"});
  batch.create(db.doc("playerPrivateProfiles/"+player),{birthYear:2000});
  await batch.commit();
});
afterAll(async () => {
  if (db) await db.terminate();
  if (app) await deleteApp(app);
});
test("named database has real rules: normal reads and admin updates, hard deletes forbidden",async()=>{
  expect((await request("players/"+player,"GET")).status).toBe(200);
  expect((await request("players/"+player,"PATCH",admin)).status).toBe(200);
  expect((await request("players/"+player,"PATCH",ordinary)).status).toBe(403);
  expect((await request("players/"+player,"DELETE",admin)).status).toBe(403);
  expect((await request("playerPrivateProfiles/"+player,"GET")).status).toBe(403);
  expect((await request("playerPrivateProfiles/"+player,"GET",ordinary)).status).toBe(403);
  expect((await request("playerPrivateProfiles/"+player,"GET",admin)).status).toBe(200);
});
test("mutex blocks even administrators while public read remains possible",async()=>{
  const lock=db.doc("playerMergeLocks/global");
  await lock.create({token:"a5b-synthetic",action:"archive"});
  try {
    expect((await request("players/"+player,"PATCH",admin)).status).toBe(403);
    expect((await request("players/"+player+"-new","PATCH",admin)).status).toBe(403);
    expect((await request("playerPrivateProfiles/"+player,"PATCH",admin)).status).toBe(403);
    expect((await request("players/"+player,"GET")).status).toBe(200);
    expect((await request("playerMergeLocks/global","DELETE",admin)).status).toBe(403);
  } finally { await lock.delete(); }
  expect((await request("players/"+player,"PATCH",admin)).status).toBe(200);
});
test("job, audit, backup, epoch, lease and tombstone are server-only",async()=>{
  const batch=db.batch();
  for (const path of uidPaths) batch.create(db.doc(path),{synthetic:true});
  await batch.commit();
  try {
    for (const path of uidPaths) {
      for (const actor of [undefined,ordinary,admin]) {
        expect((await request(path,"GET",actor)).status,path).toBe(403);
        expect((await request(path,"PATCH",actor)).status,path).toBe(403);
        expect((await request(path,"DELETE",actor)).status,path).toBe(403);
      }
      expect((await db.doc(path).get()).get("synthetic"),path).toBe(true);
    }
  } finally {
    const clear=db.batch();
    for (const path of uidPaths) clear.delete(db.doc(path));
    await clear.commit();
  }
});
test("tombstone prevents an old browser recreating the archived player after unlock",async()=>{
  const ref=db.doc("players/"+player), marker=db.doc("playerMergeTombstones/"+player);
  await db.runTransaction(async tx=>{tx.delete(ref);tx.create(marker,{synthetic:true});});
  try {
    expect((await request("players/"+player,"PATCH",admin)).status).toBe(403);
    expect((await request("playerPrivateProfiles/"+player,"PATCH",admin)).status).toBe(403);
    expect((await ref.get()).exists).toBe(false);
  } finally {
    await db.runTransaction(async tx=>{tx.delete(marker);tx.create(ref,{firstName:"Demo",lastName:"Restored"});});
  }
  expect((await request("players/"+player,"PATCH",admin)).status).toBe(200);
});
