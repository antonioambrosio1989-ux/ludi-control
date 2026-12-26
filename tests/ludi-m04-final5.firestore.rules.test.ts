import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, it } from "vitest";
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from "@firebase/rules-unit-testing";

const projectId = "demo-ludi-os-rules";
const seasonId = "league-one_2026-27", oldSeason = "league-one_2025-26", playerId = "player-final5";
const marker = "individualPlayerSeasonTombstones/sp_" + Buffer.from(JSON.stringify([seasonId, playerId])).toString("base64url");
let env: RulesTestEnvironment;
const admin = () => env.authenticatedContext("final5-admin").firestore();
beforeAll(async () => {
  const match = /^127\.0\.0\.1:(\d+)$/.exec(process.env.FIRESTORE_EMULATOR_HOST ?? "");
  if (!match || Number(match[1]) < 1 || Number(match[1]) > 65535) throw new Error("Solo emulatore locale");
  env = await initializeTestEnvironment({ projectId, firestore: { host: "127.0.0.1", port: Number(match[1]), rules: readFileSync("firestore.rules", "utf8") } });
});
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await db.doc("admins/final5-admin").set({active:true});
    await db.doc("players/" + playerId).set({firstName:"Demo"});
    await db.doc(marker).set({kind:"individual-player-season-deletion-v1", seasonId, playerId});
    await db.doc("individualPlayerDeletionArchives/demo").set({private:true});
    for (const [id, season] of [["current",seasonId],["old",oldSeason]]) {
      await db.doc("seasonPlayers/" + id).set({seasonId:season,playerId,teamId:"demo",status:"inactive",shirtNumber:9});
      for (const root of ["historicalPlayerSeasonStats","disciplinaryRecords","disciplinarySuspensions","hallOfFame"]) {
        await db.doc(root + "/" + id).set({seasonId:season,playerId,status:"published"});
      }
    }
  });
});
afterAll(async () => { await env?.cleanup(); });

it("B2: denies seasonal reactivation and ordinary edits, preserves other season", async () => {
  await assertFails(admin().doc("seasonPlayers/current").update({status:"active"}));
  await assertFails(admin().doc("seasonPlayers/current").update({shirtNumber:10}));
  await assertSucceeds(admin().doc("seasonPlayers/old").update({shirtNumber:10}));
  await assertSucceeds(admin().doc("seasonPlayers/old").update({status:"active"}));
});
for (const root of ["historicalPlayerSeasonStats","disciplinaryRecords","disciplinarySuspensions","hallOfFame"]) {
  it(root + ": cannot recreate or update B2 reference, other season allowed", async () => {
    await assertFails(admin().doc(root + "/new").set({seasonId,playerId,status:"published"}));
    await assertFails(admin().doc(root + "/current").update({note:"changed"}));
    await assertSucceeds(admin().doc(root + "/old").update({note:"changed"}));
    await assertSucceeds(admin().doc(root + "/new-old").set({seasonId:oldSeason,playerId,status:"published"}));
  });
}
it("archive and markers inaccessible even to admin, including descendants", async () => {
  for (const path of [marker,"individualPlayerDeletionArchives/demo"]) {
    await assertFails(admin().doc(path).get());
    await assertFails(admin().doc(path).delete());
    await assertFails(admin().doc(path).set({overwrite:true}));
    await assertFails(admin().doc(path + "/parts/demo").set({overwrite:true}));
  }
});
it("global lock still denies even permitted ordinary edits; public reads unchanged", async () => {
  await env.withSecurityRulesDisabled(ctx => ctx.firestore().doc("playerMergeLocks/global").set({active:true}));
  await assertFails(admin().doc("seasonPlayers/old").update({shirtNumber:12}));
  await assertSucceeds(env.unauthenticatedContext().firestore().doc("seasonPlayers/old").get());
});
