import { readFileSync } from "node:fs";
import { afterAll, beforeAll, it } from "vitest";
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from "@firebase/rules-unit-testing";
let env: RulesTestEnvironment;
beforeAll(async () => {
  const host = process.env.FIRESTORE_EMULATOR_HOST ?? "";
  if (!/^127\.0\.0\.1:\d+$/.test(host) || process.env.GCLOUD_PROJECT !== "demo-ludi-os-rules") throw new Error("SOLO EMULATORI DEMO");
  env = await initializeTestEnvironment({ projectId: "demo-ludi-os-rules", firestore: {
    host: "127.0.0.1", port: Number(host.split(":")[1]), rules: readFileSync("firestore.rules", "utf8")
  } });
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    await ctx.firestore().doc("admins/r44-mvp-admin").set({ active: true });
    await ctx.firestore().doc("mvps/r44-existing").set({ playerId: "r44-old" });
  });
});
afterAll(async () => { await env?.cleanup(); });
it("preserves public MVP reads but blocks direct admin create, update and delete", async () => {
  const db = env.authenticatedContext("r44-mvp-admin").firestore();
  await assertSucceeds(env.unauthenticatedContext().firestore().doc("mvps/r44-existing").get());
  await assertFails(db.doc("mvps/r44-new").set({ playerId: "r44-new" }));
  await assertFails(db.doc("mvps/r44-existing").update({ playerId: "r44-new" }));
  await assertFails(db.doc("mvps/r44-existing").delete());
});
