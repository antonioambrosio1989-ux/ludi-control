import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, it } from "vitest";
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from "@firebase/rules-unit-testing";
const projectId = "demo-ludi-os-rules";
let env: RulesTestEnvironment;
beforeAll(async () => {
  const hostValue = process.env.FIRESTORE_EMULATOR_HOST ?? "";
  const [host, portText] = hostValue.split(":");
  const port = Number(portText);
  if (process.env.GCLOUD_PROJECT !== projectId || process.env.GOOGLE_CLOUD_PROJECT !== projectId || host !== "127.0.0.1" || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error("SOLO EMULATORI DEMO");
  env = await initializeTestEnvironment({ projectId, firestore: { host, port, rules: readFileSync("firestore.rules", "utf8") } });
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await db.doc("admins/communication-admin").set({ active: true });
    for (const collection of ["officialCommunications", "finalStageOfficialCommunications"]) {
      await db.doc(`${collection}/draft`).set({ status: "draft" });
      await db.doc(`${collection}/published`).set({ status: "published" });
    }
  });
});
afterAll(async () => { await env?.cleanup(); });
describe.each(["officialCommunications", "finalStageOfficialCommunications"])("Cutover %s", collection => {
  it("permits published reads and protects drafts", async () => {
    const publicDb = env.unauthenticatedContext().firestore();
    const adminDb = env.authenticatedContext("communication-admin").firestore();
    await assertSucceeds(publicDb.doc(`${collection}/published`).get());
    await assertFails(publicDb.doc(`${collection}/draft`).get());
    await assertSucceeds(adminDb.doc(`${collection}/draft`).get());
  });
  it("blocks direct admin creation, modification and deletion", async () => {
    const adminDb = env.authenticatedContext("communication-admin").firestore();
    await assertFails(adminDb.doc(`${collection}/new`).set({ status: "draft" }));
    await assertFails(adminDb.doc(`${collection}/draft`).update({ status: "published" }));
    await assertFails(adminDb.doc(`${collection}/published`).delete());
  });
});
