import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";

const projectId = "demo-ludi-os-rules";
let env: RulesTestEnvironment;
const rosterPath = "seasonPlayers/market-check-player";

function getEmulator() {
  const value = process.env.FIRESTORE_EMULATOR_HOST;
  if (!value) {
    throw new Error("FIRESTORE_EMULATOR_HOST assente: avviare via firebase emulators:exec.");
  }
  const [host, portString] = value.split(":");
  const port = Number(portString);
  if (host !== "127.0.0.1" || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("Emulatore locale obbligatorio (127.0.0.1).");
  return { host, port };
}

async function seed() {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await db.doc("admins/admin-market-test").set({ active: true });
    await db.doc(rosterPath).set({
      seasonId: "season-market-test",
      playerId: "player-market-test",
      teamId: "team-a",
      initialTeamId: "team-a",
      transferHistory: [],
      status: "active",
      shirtNumber: 9,
    });
  });
}

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId,
    firestore: {
      ...getEmulator(),
      rules: readFileSync(resolve(process.cwd(), "firestore.rules"), "utf8"),
    },
  });
});

beforeEach(async () => {
  await env.clearFirestore();
  await seed();
});

afterAll(async () => {
  await env?.cleanup();
});

function adminDb() {
  return env.authenticatedContext("admin-market-test").firestore();
}

function ordinaryDb() {
  return env.authenticatedContext("regular-market-test").firestore();
}

describe("Mercato - Firestore Security Rules Fase 5C", () => {
  it("admin: modifica ordinaria della rosa consentita", async () => {
    await assertSucceeds(adminDb().doc(rosterPath).update({ shirtNumber: 11 }));
  });

  it("utente ordinario: modifica della rosa negata", async () => {
    await assertFails(ordinaryDb().doc(rosterPath).update({ shirtNumber: 11 }));
  });

  it("admin: cambio diretto teamId negato", async () => {
    await assertFails(adminDb().doc(rosterPath).update({ teamId: "team-b" }));
  });

  it("admin: modifica diretta initialTeamId negata", async () => {
    await assertFails(adminDb().doc(rosterPath).update({ initialTeamId: "team-b" }));
  });

  it("admin: modifica diretta transferHistory negata", async () => {
    await assertFails(adminDb().doc(rosterPath).update({ transferHistory: [{ toTeamId: "team-b" }] }));
  });

  it("admin: cancellazione iscrizione negata", async () => {
    await assertFails(adminDb().doc(rosterPath).delete());
  });

  it("admin: creazione diretta nuova iscrizione negata", async () => {
    await assertFails(adminDb().doc("seasonPlayers/market-check-new").set({
      seasonId: "season-market-test", playerId: "player-market-2", teamId: "team-b", status: "active",
    }));
  });

  it("admin: eliminazione e ricreazione per cambio squadra negata", async () => {
    const db = adminDb();
    const batch = db.batch();
    batch.delete(db.doc(rosterPath));
    batch.set(db.doc(rosterPath), {
      seasonId: "season-market-test", playerId: "player-market-test",
      teamId: "team-b", status: "active",
    });
    await assertFails(batch.commit());
  });

  it("admin: modifica diretta playerId negata", async () => {
    await assertFails(adminDb().doc(rosterPath).update({ playerId: "player-different" }));
  });

  it("admin: modifica diretta seasonId negata", async () => {
    await assertFails(adminDb().doc(rosterPath).update({ seasonId: "another-season" }));
  });

  it("admin: stato transferred imposto dal client negato", async () => {
    await assertFails(adminDb().doc(rosterPath).update({ status: "transferred" }));
  });

  it("admin: passaggio active a inactive consentito", async () => {
    await assertSucceeds(adminDb().doc(rosterPath).update({ status: "inactive" }));
  });

  it("admin: scrittura diretta seasonTransfers negata", async () => {
    await assertFails(adminDb().doc("seasonTransfers/market-check-transfer").set({ seasonId: "season-market-test" }));
  });

  it("admin: scrittura diretta seasonPlayerKeys negata", async () => {
    await assertFails(adminDb().doc("seasonPlayerKeys/market-check-key").set({ seasonId: "season-market-test" }));
  });
});


describe("R4.4D.5B.1 - Player deletion freeze", () => {
  const publicPath = "players/delete-guard-player";
  const privatePath = "playerPrivateProfiles/delete-guard-player";

  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await db.doc(publicPath).set({ firstName: "Demo", lastName: "Player" });
      await db.doc(privatePath).set({ birthYear: 1990 });
    });
  });

  it("denies direct admin public deletion", async () => {
    await assertFails(adminDb().doc(publicPath).delete());
  });

  it("denies direct admin private deletion", async () => {
    await assertFails(adminDb().doc(privatePath).delete());
  });

  it("denies the old atomic deletion batch and preserves both documents", async () => {
    const db = adminDb();
    const batch = db.batch();
    batch.delete(db.doc(publicPath));
    batch.delete(db.doc(privatePath));
    await assertFails(batch.commit());
    await env.withSecurityRulesDisabled(async (ctx) => {
      const privileged = ctx.firestore();
      if (!(await privileged.doc(publicPath).get()).exists ||
          !(await privileged.doc(privatePath).get()).exists) {
        throw new Error("Deletion batch modified a profile");
      }
    });
  });

  it("preserves admin creation and ordinary profile updates", async () => {
    const db = adminDb();
    await assertSucceeds(db.doc("players/delete-guard-new").set({ firstName: "Demo", lastName: "New" }));
    await assertSucceeds(db.doc("playerPrivateProfiles/delete-guard-new").set({ birthYear: 1991 }));
    await assertSucceeds(db.doc(publicPath).update({ firstName: "Updated" }));
    await assertSucceeds(db.doc(privatePath).update({ birthYear: 1992 }));
  });
});


describe("R4.4D.5E - Final stage identity immutability", () => {
  const entry = "finalStagePlayers/final-stage-demo";
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().doc(entry).set({
        playerId: "demo-original", seasonId: "demo-season",
        teamId: "demo-team", role: "Difensore", shirtNumber: 5,
      });
    });
  });

  it("rejects changing the registered player identity", async () => {
    await assertFails(adminDb().doc(entry).update({ playerId: "demo-other" }));
  });

  it("rejects direct role and shirt number updates after cutover", async () => {
    await assertFails(adminDb().doc(entry).update({ role: "Attaccante", shirtNumber: 9 }));
  });

  it("rejects removing the registered identity by replacement", async () => {
    await assertFails(adminDb().doc(entry).set({ teamId: "demo-team", role: "Difensore" }));
  });
});


describe("R5.5E - historical orphan membership guard", () => {
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().doc(rosterPath).update({ status: "inactive" });
    });
  });
  it("rejects direct reactivation of an orphan", async () => {
    await assertFails(adminDb().doc(rosterPath).update({ status: "active" }));
  });
  it("preserves ordinary edits to inactive historical records", async () => {
    await assertSucceeds(adminDb().doc(rosterPath).update({ shirtNumber: 12 }));
  });
  it("permits reactivation when the profile exists", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().doc("players/player-market-test").set({ firstName: "Demo" });
    });
    await assertSucceeds(adminDb().doc(rosterPath).update({ status: "active" }));
  });
  it("rejects reactivation of a tombstoned profile", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().doc("players/player-market-test").set({ firstName: "Demo" });
      await ctx.firestore().doc("playerMergeTombstones/player-market-test").set({ active: true });
    });
    await assertFails(adminDb().doc(rosterPath).update({ status: "active" }));
  });
  it("rejects creating the missing profile and reactivating in the same client batch", async () => {
    const db = adminDb();
    const batch = db.batch();
    batch.set(db.doc("players/player-market-test"), { firstName: "Demo" });
    batch.update(db.doc(rosterPath), { status: "active" });
    await assertFails(batch.commit());
  });
});
