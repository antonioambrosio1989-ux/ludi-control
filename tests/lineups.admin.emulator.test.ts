/**
 * Integration tests: Firestore Emulator only; Firebase Auth deliberately mocked.
 * Run using vitest.emulator.config.mts with LUDI_TEST_PROFILE=lineups and emulator already started.
 * Test records are individually scoped and removed after each test.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { initializeApp, deleteApp, type App } from "firebase-admin/app";
import { getFirestore, type Firestore, type DocumentReference } from "firebase-admin/firestore";
import { NextRequest } from "next/server";

const PROJECT = "demo-ludi-market-confirm";
const UID = `test_lineups_${randomUUID().replaceAll("-", "")}`;

vi.mock("@/src/lib/firebaseAdmin", async () => {
  const { initializeApp, getApps } = await import("firebase-admin/app");
  const { getFirestore } = await import("firebase-admin/firestore");
  const name = "lineups-route-emulator-test";
  const app = getApps().find((item) => item.name === name) ?? initializeApp({ projectId: PROJECT }, name);
  return {
    adminDb: getFirestore(app, "default"),
    adminAuth: {
      verifyIdToken: vi.fn(async (token: string) => {
        if (token !== "test-admin-token") throw new Error("Unauthenticated");
        return { uid: UID };
      }),
    },
  };
});

type Handler = (request: NextRequest) => Promise<Response>;
type Guest = { id: string; name: string; firstName?: string; lastName?: string; birthYear?: number; role?: string; shirtNumber?: number };
let app: App;
let db: Firestore;
let lineupPost: Handler;
let registryPost: Handler;
let refs: DocumentReference[] = [];
let testId = "";
let seasonId = "";
let matchId = "";
let teamId = "";
let opponentId = "";
let competitionId = "";
let requestRef: DocumentReference;
let lineupRef: DocumentReference;

const guest = (id: string, name: string, details: Partial<Guest> = {}): Guest => ({ id, name, ...details });
const tracked = (path: string) => {
  const ref = db.doc(path);
  refs.push(ref);
  return ref;
};
const post = async (handler: Handler, body: object, authorized = true) => {
  const request = new NextRequest("http://localhost/api/admin/test", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(authorized ? { Authorization: "Bearer test-admin-token" } : {}),
    },
    body: JSON.stringify(body),
  });
  const response = await handler(request);
  return { status: response.status, body: await response.json() as Record<string, unknown> };
};
const common = () => ({ matchId, seasonId, teamId, side: "home" as const });

async function seedLineup(guests: Guest[], extra: Record<string, unknown> = {}) {
  const payload = {
    teamId,
    playerIds: [] as string[],
    guestPlayers: guests,
    approvedGuestIds: [] as string[],
    goalkeeperId: null as string | null,
    status: "needs_review",
    ...extra,
  };
  await lineupRef.set({ matchId, seasonId, home: payload });
  await requestRef.set({ matchId, seasonId, ...payload });
}

async function cleanup() {
  // Collect documents created by the API as well as explicitly seeded documents.
  const [audits, seasonPlayers, players, identities] = await Promise.all([
    db.collection("lineupAdminEdits").where("matchId", "==", matchId).get(),
    db.collection("seasonPlayers").where("seasonId", "==", seasonId).get(),
    db.collection("players").where("competitionId", "==", competitionId).get(),
    db.collection("playerIdentityKeys").where("competitionId", "==", competitionId).get(),
  ]);
  const discovered = [...audits.docs, ...seasonPlayers.docs, ...players.docs, ...identities.docs].map((doc) => doc.ref);
  for (const roster of seasonPlayers.docs) {
    const playerId = roster.get("playerId");
    if (typeof playerId === "string") {
      const key = "sp_" + Buffer.from(JSON.stringify([seasonId, playerId]), "utf8").toString("base64url");
      discovered.push(db.collection("seasonPlayerKeys").doc(key));
    }
  }
  for (const player of players.docs) discovered.push(db.collection("playerPrivateProfiles").doc(player.id));
  const unique = new Map([...refs, ...discovered].map((ref) => [ref.path, ref]));
  for (const ref of unique.values()) await ref.delete();
  refs = [];
}

beforeAll(async () => {
  if (process.env.FIREBASE_ADMIN_PROJECT_ID !== PROJECT ||
      process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:8080" ||
      process.env.FIREBASE_AUTH_EMULATOR_HOST !== "127.0.0.1:9099") {
    throw new Error("TEST BLOCCATO: serve il progetto demo e gli emulatori su 8080/9099.");
  }
  // Enforce emulator readiness, not only configured environment variables.
  const probe = await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/`);
  if (!probe.ok && probe.status >= 500) throw new Error("Firestore Emulator non raggiungibile.");

  app = initializeApp({ projectId: PROJECT }, `test-${randomUUID()}`);
  db = getFirestore(app, "default");
  const { POST: lineups } = await import("@/app/api/admin/lineups/route");
  const { POST: registry } = await import("@/app/api/admin/season-roster-registry/route");
  lineupPost = lineups;
  registryPost = registry;
  await db.doc(`admins/${UID}`).set({ active: true });
});

afterAll(async () => {
  if (db) await db.doc(`admins/${UID}`).delete();
  if (app) await deleteApp(app);
});

beforeEach(async () => {
  testId = randomUUID().replaceAll("-", "");
  seasonId = `ls_${testId}`;
  matchId = `lm_${testId}`;
  teamId = `lt_${testId}`;
  opponentId = `lo_${testId}`;
  competitionId = `lc_${testId}`;
  await Promise.all([
    tracked(`seasons/${seasonId}`).set({ status: "active", competitionId, regularSeasonClosed: false }),
    tracked(`seasons/${seasonId}/teamEntries/${teamId}`).set({ status: "active", teamId }),
    tracked(`matches/${matchId}`).set({ seasonId, homeTeamId: teamId, awayTeamId: opponentId }),
  ]);
  lineupRef = tracked(`matchLineups/${matchId}`);
  requestRef = tracked(`lineupRequests/${matchId}__${teamId}`);
});

afterEach(async () => {
  if (db && seasonId) await cleanup();
});

describe("Ludi Control â€” API formazioni (emulatore Firestore)", () => {
  it("blocks all four lineup mutations during merge and permits retry", async () => {
    await seedLineup([guest("g1", "Allocca Giovanni")]);
    const lock = db.doc("playerMergeLocks/global");
    await lock.create({token:"lineups-demo-test", action:"apply"});
    const base = {...common(), guestId:"g1", expectedGuestName:"Allocca Giovanni"};
    try {
      for (const body of [
        {...base, action:"approve_guest"},
        {...base, action:"rename_guest", firstName:"Giovanni",lastName:"Allocca"},
        {...base, action:"delete_guest"},
        {...common(), playerIds:[],expectedPlayerIds:[],goalkeeperId:null,expectedGoalkeeperId:null},
      ]) expect((await post(lineupPost,body)).status).toBe(409);
      expect((await lineupRef.get()).get("home.approvedGuestIds")).toEqual([]);
      expect((await db.collection("lineupAdminEdits").where("matchId","==",matchId).get()).empty).toBe(true);
    } finally { await lock.delete(); }
    expect((await post(lineupPost,{...base,action:"approve_guest"})).status).toBe(200);
  });
  it("rejects stale active roster containing a tombstoned identity", async () => {
    const id = `merged_${testId}`;
    await seedLineup([]);
    await tracked(`players/${id}`).set({competitionId});
    await tracked(`seasonPlayers/stale_${testId}`).set({seasonId, teamId, playerId:id,status:"active"});
    await tracked(`playerMergeTombstones/${id}`).set({targetPlayerId:"target"});
    const response = await post(lineupPost,{...common(),playerIds:[id],expectedPlayerIds:[],goalkeeperId:null,expectedGoalkeeperId:null});
    expect(response.status).toBe(409);
    expect((await lineupRef.get()).get("home.playerIds")).toEqual([]);
  });
  it("approva un temporaneo soltanto nella partita", async () => {
    await seedLineup([guest("g1", "Allocca Giovanni")]);
    const response = await post(lineupPost, { action: "approve_guest", ...common(), guestId: "g1", expectedGuestName: "Allocca Giovanni" });
    expect(response.status).toBe(200);
    expect((await lineupRef.get()).get("home.approvedGuestIds")).toEqual(["g1"]);
    expect((await requestRef.get()).get("approvedGuestIds")).toEqual(["g1"]);
    expect((await db.collection("seasonPlayers").where("seasonId", "==", seasonId).get()).empty).toBe(true);
  });

  it("consente di salvare un portiere temporaneo giÃ  approvato", async () => {
    await seedLineup([guest("g1", "Allocca Giovanni")], { approvedGuestIds: ["g1"] });
    const response = await post(lineupPost, {
      ...common(), playerIds: [], expectedPlayerIds: [], goalkeeperId: "g1", expectedGoalkeeperId: null,
      guestGoalkeeperName: null,
    });
    expect(response.status).toBe(200);
    expect((await lineupRef.get()).get("home.goalkeeperId")).toBe("g1");
  });

  it("modifica nome, cognome, anno, ruolo e numero su entrambe le raccolte", async () => {
    await seedLineup([guest("g1", "Aloca Giovani")]);
    const response = await post(lineupPost, {
      action: "rename_guest", ...common(), guestId: "g1", expectedGuestName: "Aloca Giovani",
      lastName: "Allocca", firstName: "Giovanni", birthYear: 1998,
      role: "Portiere", shirtNumber: 1,
    });
    expect(response.status).toBe(200);
    const updated = (await lineupRef.get()).get("home.guestPlayers") as Guest[];
    expect(updated[0]).toMatchObject({ name: "Allocca Giovanni", lastName: "Allocca", firstName: "Giovanni", birthYear: 1998, role: "Portiere", shirtNumber: 1 });
    expect((await requestRef.get()).get("guestPlayers")).toEqual(updated);
  });

  it("elimina soltanto il duplicato giÃ  approvato e mantiene l'altro Allocca", async () => {
    await seedLineup([guest("g1", "Allocca Giovanni"), guest("g2", "Allocca Giovanni")], {
      approvedGuestIds: ["g1", "g2"], goalkeeperId: "g2", goalkeeper: { kind: "guest", guestPlayerId: "g2" },
    });
    const response = await post(lineupPost, { action: "delete_guest", ...common(), guestId: "g2", expectedGuestName: "Allocca Giovanni" });
    expect(response.status).toBe(200);
    const home = (await lineupRef.get()).get("home") as Record<string, unknown>;
    expect(home.guestPlayers).toEqual([guest("g1", "Allocca Giovanni")]);
    expect(home.approvedGuestIds).toEqual(["g1"]);
    expect(home.goalkeeperId).toBeNull();
    expect((await requestRef.get()).get("guestPlayers")).toEqual(home.guestPlayers);
    expect((await requestRef.get()).get("goalkeeperId")).toBeNull();
  });

  it("rifiuta una modifica concorrente basata su nominativo precedente", async () => {
    await seedLineup([guest("g1", "Allocca Giovanni")]);
    const response = await post(lineupPost, { action: "delete_guest", ...common(), guestId: "g1", expectedGuestName: "Altro Nome" });
    expect(response.status).not.toBe(200);
    expect(((await lineupRef.get()).get("home.guestPlayers") as Guest[])).toHaveLength(1);
  });

  it("inserisce in lista un nuovo giocatore in modo atomico", async () => {
    await seedLineup([guest("g1", "Allocca Giovanni", { firstName: "Giovanni", lastName: "Allocca", birthYear: 1998, role: "Portiere", shirtNumber: 1 })], {
      approvedGuestIds: ["g1"], goalkeeperId: "g1", goalkeeper: { kind: "guest", guestPlayerId: "g1" },
    });
    const response = await post(registryPost, { action: "register_lineup_guest", ...common(), guestId: "g1", expectedGuestName: "Allocca Giovanni" });
    expect(response.status).toBe(200);
    const playerId = response.body.playerId as string;
    expect(playerId).toBeTruthy();
    const profile = await db.doc(`players/${playerId}`).get();
    expect(profile.get("firstName")).toBe("Giovanni");
    expect((await db.doc(`playerPrivateProfiles/${playerId}`).get()).get("birthYear")).toBe(1998);
    const roster = await db.collection("seasonPlayers").where("seasonId", "==", seasonId).get();
    expect(roster.size).toBe(1);
    expect(roster.docs[0].data()).toMatchObject({ playerId, teamId, role: "Portiere", shirtNumber: 1, status: "active" });
    const home = (await lineupRef.get()).get("home") as Record<string, unknown>;
    expect(home.guestPlayers).toEqual([]);
    expect(home.approvedGuestIds).toEqual([]);
    expect(home.playerIds).toEqual([playerId]);
    expect(home.goalkeeperId).toBe(playerId);
  });

  it("non registra due volte il medesimo ospite dopo la conversione", async () => {
    await seedLineup([guest("g1", "Allocca Giovanni", { firstName: "Giovanni", lastName: "Allocca", birthYear: 1998, role: "Portiere", shirtNumber: 1 })]);
    const payload = { action: "register_lineup_guest", ...common(), guestId: "g1", expectedGuestName: "Allocca Giovanni" };
    const first = await post(registryPost, payload);
    expect(first.status).toBe(200);
    const second = await post(registryPost, payload);
    expect(second.status).toBe(409);
    expect((await db.collection("seasonPlayers").where("seasonId", "==", seasonId).get()).size).toBe(1);
  });

  it("richiede selezione esplicita anche con anno di nascita uguale", async () => {
    const existingId = `pe_${testId}`;
    await tracked(`players/${existingId}`).set({ competitionId, firstName: "Giovanni", lastName: "Allocca" });
    await tracked(`playerPrivateProfiles/${existingId}`).set({ birthYear: 1998 });
    await seedLineup([guest("g1", "Allocca Giovanni", { firstName: "Giovanni", lastName: "Allocca", birthYear: 1998, role: "Difensore", shirtNumber: 4 })]);
    const payload = { action: "register_lineup_guest", ...common(), guestId: "g1", expectedGuestName: "Allocca Giovanni" };
    const choice = await post(registryPost, payload);
    expect(choice.status).toBe(409);
    expect(choice.body.code).toBe("IDENTITY_CHOICE_REQUIRED");
    expect(choice.body.candidates).toEqual(expect.arrayContaining([expect.objectContaining({id: existingId, birthYear: 1998, selectable: true})]));
    expect((await db.collection("seasonPlayers").where("seasonId", "==", seasonId).get()).empty).toBe(true);
    const response = await post(registryPost, {...payload, identity: {kind: "existing", playerId: existingId}});
    expect(response.status).toBe(200);
    expect(response.body.playerId).toBe(existingId);
    expect((await db.collection("players").where("competitionId", "==", competitionId).get()).size).toBe(1);
  });

  it("consente un nuovo omonimo senza modificare il precedente privo di anno", async () => {
    const existingId = `pe_${testId}`;
    const oldRef = tracked(`players/${existingId}`);
    await oldRef.set({ competitionId, firstName: "Giovanni", lastName: "Allocca" });
    const oldBefore = (await oldRef.get()).data();
    await seedLineup([guest("g1", "Allocca Giovanni", { firstName: "Giovanni", lastName: "Allocca", role: "Portiere", shirtNumber: 1 })]);
    const payload = { action: "register_lineup_guest", ...common(), guestId: "g1", expectedGuestName: "Allocca Giovanni" };
    const response = await post(registryPost, payload);
    expect(response.status).toBe(409);
    expect(response.body.code).toBe("IDENTITY_CHOICE_REQUIRED");
    expect((await db.collection("seasonPlayers").where("seasonId", "==", seasonId).get()).empty).toBe(true);
    const created = await post(registryPost, {...payload, identity: {kind: "new", birthYear: 1998}});
    expect(created.status).toBe(200);
    const newId = created.body.playerId as string;
    expect(newId).not.toBe(existingId);
    expect((await db.doc(`playerPrivateProfiles/${newId}`).get()).get("birthYear")).toBe(1998);
    expect((await oldRef.get()).data()).toEqual(oldBefore);
    expect((await db.doc(`playerPrivateProfiles/${existingId}`).get()).exists).toBe(false);
    expect((await lineupRef.get()).get("home.playerIds")).toEqual([newId]);
  });

  it("riusa l'iscrizione attiva della stessa squadra senza duplicare la rosa", async () => {
    const existingId = `pe_${testId}`;
    await tracked(`players/${existingId}`).set({ competitionId, firstName: "Giovanni", lastName: "Allocca" });
    const roster = tracked(`seasonPlayers/rs_${testId}`);
    await roster.set({ seasonId, playerId: existingId, teamId, role: "Difensore", shirtNumber: 4, status: "active" });
    await seedLineup([guest("g1", "Allocca Giovanni", { firstName: "Giovanni", lastName: "Allocca", role: "Difensore", shirtNumber: 4 })]);
    const payload = { action: "register_lineup_guest", ...common(), guestId: "g1", expectedGuestName: "Allocca Giovanni" };
    const before = (await roster.get()).data();
    const selected = await post(registryPost, {...payload, identity: {kind: "existing", playerId: existingId}});
    expect(selected.status).toBe(200);
    expect((await roster.get()).data()).toEqual(before);
    expect((await db.collection("seasonPlayers").where("seasonId", "==", seasonId).get()).size).toBe(1);
    expect((await lineupRef.get()).get("home.playerIds")).toEqual([existingId]);
  });

  it("blocca duplicati con anno uguale e iscrizioni a un'altra squadra", async () => {
    const existingId = `pe_${testId}`;
    await tracked(`players/${existingId}`).set({ competitionId, firstName: "Giovanni", lastName: "Allocca" });
    await tracked(`playerPrivateProfiles/${existingId}`).set({ birthYear: 1998 });
    await tracked(`seasonPlayers/rs_${testId}`).set({ seasonId, playerId: existingId, teamId: opponentId, role: "Difensore", status: "active" });
    await seedLineup([guest("g1", "Allocca Giovanni", { firstName: "Giovanni", lastName: "Allocca", role: "Difensore" })]);
    const payload = { action: "register_lineup_guest", ...common(), guestId: "g1", expectedGuestName: "Allocca Giovanni" };
    for (const identity of [{kind: "new", birthYear: 1998}, {kind: "existing", playerId: existingId}]) {
      expect((await post(registryPost, {...payload, identity})).status).toBe(409);
    }
    expect((await db.collection("players").where("competitionId", "==", competitionId).get()).size).toBe(1);
    expect((await lineupRef.get()).get("home.guestPlayers")).toHaveLength(1);
  });

  it("rifiuta il numero di maglia giÃ  occupato senza cambiare la formazione", async () => {
    const existingId = `pe_${testId}`;
    await tracked(`seasonPlayers/rs_${testId}`).set({ seasonId, playerId: existingId, teamId, role: "Portiere", shirtNumber: 1, status: "active" });
    await seedLineup([guest("g1", "Allocca Giovanni", { firstName: "Giovanni", lastName: "Allocca", birthYear: 1998, role: "Portiere", shirtNumber: 1 })]);
    const response = await post(registryPost, { action: "register_lineup_guest", ...common(), guestId: "g1", expectedGuestName: "Allocca Giovanni" });
    expect(response.status).toBe(409);
    expect((await db.collection("seasonPlayers").where("seasonId", "==", seasonId).get()).size).toBe(1);
    expect(((await lineupRef.get()).get("home.guestPlayers") as Guest[])).toHaveLength(1);
  });
});

describe("Verifica identità nell'approvazione temporanea V2", () => {
  it("richiede scelta, legge tabellini e approva un omonimo senza iscriverlo", async () => {
    const id = `existing_${testId}`;
    await tracked(`players/${id}`).set({competitionId, firstName:"Giovanni",lastName:"Allocca"});
    await tracked(`seasonPlayers/old_${testId}`).set({seasonId, playerId:id, teamId, status:"inactive"});
    await tracked(`matchReports/report_${testId}`).set({seasonId,status:"published",matchId,data:{homePresentPlayerIds:[id],goals:[{scorerPlayerId:id,type:"action"}]}});
    await seedLineup([guest("g1","Allocca Giovanni",{firstName:"Giovanni",lastName:"Allocca",role:"Portiere"})]);
    const payload = {...common(),action:"approve_lineup_guest",guestId:"g1",expectedGuestName:"Allocca Giovanni"};
    const legacy = await post(lineupPost,{...payload,action:"approve_guest"});
    expect(legacy.status).toBe(409);
    const choice = await post(registryPost,payload);
    expect(choice.status).toBe(409); expect(choice.body.code).toBe("IDENTITY_CHOICE_REQUIRED");
    expect(choice.body.candidates).toEqual(expect.arrayContaining([expect.objectContaining({id,history:expect.arrayContaining([expect.objectContaining({appearances:1,goals:1})])})]));
    expect((await lineupRef.get()).get("home.approvedGuestIds")).toEqual([]);
    expect((await post(registryPost,{...payload,identity:{kind:"existing",playerId:id}})).status).toBe(200);
    expect((await lineupRef.get()).get("home.approvedGuestIds")).toEqual(["g1"]);
    expect((await lineupRef.get()).get("home.playerIds")).toEqual([]);
    expect((await db.collection("seasonPlayers").where("seasonId","==",seasonId).get()).size).toBe(1);
  });
  it("crea un nuovo omonimo esplicito senza rosa e conserva il vecchio", async () => {
    const id = `existing_${testId}`;
    const old = tracked(`players/${id}`); await old.set({competitionId,firstName:"Giovanni",lastName:"Allocca"});
    const before = (await old.get()).data();
    await seedLineup([guest("g1","Allocca Giovanni",{firstName:"Giovanni",lastName:"Allocca",role:"Portiere"})]);
    const result = await post(registryPost,{...common(),action:"approve_lineup_guest",guestId:"g1",expectedGuestName:"Allocca Giovanni",identity:{kind:"new",birthYear:1999}});
    expect(result.status).toBe(200); expect(result.body.playerId).not.toBe(id);
    expect((await old.get()).data()).toEqual(before);
    expect((await db.doc(`playerPrivateProfiles/${result.body.playerId}`).get()).get("birthYear")).toBe(1999);
    expect((await db.collection("seasonPlayers").where("seasonId","==",seasonId).get()).empty).toBe(true);
    expect((await lineupRef.get()).get("home.guestPlayers")).toEqual([expect.objectContaining({id:"g1",birthYear:1999})]);
  });
});


describe("Verifica preventiva identità senza scritture V2 FIX2", () => {
  for (const action of ["register_lineup_guest", "approve_lineup_guest"]) {
    for (const hasMatch of [false, true]) {
      it(`${action}: anteprima ${hasMatch ? "con omonimo" : "senza omonimi"} non modifica alcun dato`, async () => {
        const firstName = `Nome${testId}`;
        const lastName = "Verifica";
        const name = `${lastName} ${firstName}`;
        const playerId = `preview_${testId}`;
        if (hasMatch) await tracked(`players/${playerId}`).set({competitionId, firstName, lastName});
        await seedLineup([guest("g1", name, {firstName, lastName, role:"Difensore", birthYear:2002})]);
        const beforeLineup = (await lineupRef.get()).data();
        const beforeRequest = (await requestRef.get()).data();
        const payload = {...common(), action, guestId:"g1", expectedGuestName:name};
        const result = await post(registryPost, {...payload, identityPreview:true});
        expect(result.status).toBe(200);
        expect(result.body.code).toBe("IDENTITY_PREVIEW");
        expect(result.body.writesAllowed).toBe(true);
        expect(result.body.candidates).toEqual(hasMatch ? [expect.objectContaining({id:playerId,birthYear:null})] : []);
        expect((await lineupRef.get()).data()).toEqual(beforeLineup);
        expect((await requestRef.get()).data()).toEqual(beforeRequest);
        expect((await db.collection("players").where("competitionId","==",competitionId).get()).size).toBe(hasMatch ? 1 : 0);
        expect((await db.collection("seasonPlayers").where("seasonId","==",seasonId).get()).empty).toBe(true);
        expect((await db.collection("lineupAdminEdits").where("matchId","==",matchId).get()).empty).toBe(true);
        expect((await db.collection("playerIdentityKeys").where("competitionId","==",competitionId).get()).empty).toBe(true);
        if (hasMatch) {
          expect((await post(registryPost,payload)).status).toBe(409);
        } else {
          expect((await post(registryPost,payload)).status).toBe(200);
        }
      });
    }
  }
});


describe("Verifica omonimi con registro in sola lettura V2 FIX3", () => {
  it("consente solo le anteprime autenticate e mantiene bloccate tutte le scritture", async () => {
    const firstName = `Nome${testId}`;
    const lastName = "Verifica";
    const name = `${lastName} ${firstName}`;
    const playerId = `readonly_${testId}`;
    await tracked(`players/${playerId}`).set({competitionId, firstName, lastName});
    await seedLineup([guest("g1", name, {firstName, lastName, role:"Difensore", birthYear:2002})]);
    const beforeLineup = (await lineupRef.get()).data();
    const beforeRequest = (await requestRef.get()).data();
    // Keep emulator host and mocked SDK project unchanged. Reload only to exercise
    // the same closed write gate as localhost/Preview, without accessing production.
    vi.stubEnv("FIREBASE_ADMIN_PROJECT_ID", "demo-ludi-readonly-policy-test");
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("LUDI_ROSTER_WRITES_ENABLED", "false");
    vi.stubEnv("LUDI_PLAYER_MERGE_V3_I5_DEMO", "false");
    try {
      vi.resetModules();
      const {POST: readOnlyPost} = await import("@/app/api/admin/season-roster-registry/route");
      for (const action of ["register_lineup_guest", "approve_lineup_guest"]) {
        const payload = {...common(), action, guestId:"g1", expectedGuestName:name};
        const preview = await post(readOnlyPost, {...payload, identityPreview:true});
        expect(preview.status).toBe(200);
        expect(preview.body.code).toBe("IDENTITY_PREVIEW");
        expect(preview.body.writesAllowed).toBe(false);
        expect(preview.body.candidates).toEqual([expect.objectContaining({id:playerId})]);
        expect((await post(readOnlyPost, {...payload, identityPreview:true}, false)).status).toBe(403);
        for (const identity of [undefined, {kind:"existing", playerId}, {kind:"new", birthYear:2002}]) {
          expect((await post(readOnlyPost, {...payload, identity})).status).toBe(403);
        }
        expect((await post(readOnlyPost, {...payload, identityPreview:"true"})).status).toBe(403);
      }
      for (const action of ["create", "createMany", "remove"]) {
        expect((await post(readOnlyPost, {action, identityPreview:true})).status).toBe(403);
      }
      expect((await lineupRef.get()).data()).toEqual(beforeLineup);
      expect((await requestRef.get()).data()).toEqual(beforeRequest);
      expect((await db.collection("players").where("competitionId","==",competitionId).get()).size).toBe(1);
      expect((await db.collection("seasonPlayers").where("seasonId","==",seasonId).get()).empty).toBe(true);
      expect((await db.collection("lineupAdminEdits").where("matchId","==",matchId).get()).empty).toBe(true);
      expect((await db.collection("playerIdentityKeys").where("competitionId","==",competitionId).get()).empty).toBe(true);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});


describe("Omonimi limitati alla competizione V2 FIX4", () => {
  for (const action of ["register_lineup_guest", "approve_lineup_guest"]) {
    it(`${action}: esclude profili esterni e rifiuta selezioni forzate`, async () => {
      const firstName = `Nome${testId}`;
      const lastName = "Verifica";
      const name = `${lastName} ${firstName}`;
      const foreignId = `foreign_${testId}`;
      const localId = `local_${testId}`;
      await tracked(`players/${foreignId}`).set({competitionId:`other_${testId}`, firstName, lastName});
      await seedLineup([guest("g1", name, {firstName, lastName, role:"Difensore", birthYear:2002})]);
      const payload = {...common(), action, guestId:"g1", expectedGuestName:name};
      const before = (await lineupRef.get()).data();
      const noLocal = await post(registryPost, {...payload, identityPreview:true});
      expect(noLocal.status).toBe(200);
      expect(noLocal.body.candidates).toEqual([]);
      await tracked(`players/${localId}`).set({competitionId, firstName, lastName});
      const local = await post(registryPost, {...payload, identityPreview:true});
      expect(local.status).toBe(200);
      expect(local.body.candidates).toEqual([expect.objectContaining({id:localId, selectable:true})]);
      const forced = await post(registryPost, {...payload, identity:{kind:"existing", playerId:foreignId}});
      expect(forced.status).toBe(409);
      expect((await lineupRef.get()).data()).toEqual(before);
      expect((await db.collection("seasonPlayers").where("seasonId","==",seasonId).get()).empty).toBe(true);
      expect((await db.collection("lineupAdminEdits").where("matchId","==",matchId).get()).empty).toBe(true);
      expect((await post(registryPost, {...payload, identity:{kind:"existing", playerId:localId}})).status).toBe(200);
    });
  }
});

describe("M04E4E3B - B2 formazione",()=>{
  const scoped=(sid:string,pid:string)=>tracked("individualPlayerSeasonTombstones/sp_"+Buffer.from(JSON.stringify([sid,pid])).toString("base64url"));
  it("rifiuta tesserato archiviato anche se una rosa obsoleta lo indica attivo",async()=>{
    const id=`scoped_${testId}`;
    await seedLineup([]);
    await tracked(`players/${id}`).set({competitionId});
    await tracked(`seasonPlayers/scoped_${testId}`).set({seasonId,teamId,playerId:id,status:"active"});
    const mark=scoped(seasonId,id);await mark.set({synthetic:true});
    const body={...common(),playerIds:[id],expectedPlayerIds:[],goalkeeperId:id,expectedGoalkeeperId:null};
    expect((await post(lineupPost,body)).status).toBe(409);
    expect((await lineupRef.get()).get("home.playerIds")).toEqual([]);
    expect((await requestRef.get()).get("playerIds")).toEqual([]);
    expect((await db.collection("lineupAdminEdits").where("matchId","==",matchId).get()).empty).toBe(true);
    await mark.delete();await scoped("different-season",id).set({synthetic:true});
    expect((await post(lineupPost,body)).status).toBe(200);
  });
  it("blocca approvazione e selezione ospite con identità archiviata; ospite normale consentito",async()=>{
    const id=`guest_${testId}`;
    await seedLineup([guest(id,"Demo Guest")],{approvedGuestIds:[id]});
    const mark=scoped(seasonId,id);await mark.set({synthetic:true});
    const keeper={...common(),playerIds:[],expectedPlayerIds:[],goalkeeperId:id,expectedGoalkeeperId:null};
    expect((await post(lineupPost,{...common(),action:"approve_guest",guestId:id,expectedGuestName:"Demo Guest"})).status).toBe(409);
    expect((await post(lineupPost,keeper)).status).toBe(409);
    expect((await lineupRef.get()).get("home.goalkeeperId")).toBeNull();
    await mark.delete();
    expect((await post(lineupPost,keeper)).status).toBe(200);
  });
});

describe("N18 — convocati dei presidenti restano provvisori", () => {
  const guestId = () => "guest_web_" + testId;
  async function snapshotRegistry() {
    // All registry collections are isolated in the local demo project.
    const collections = ["players", "playerPrivateProfiles", "playerIdentityKeys", "seasonPlayers", "seasonPlayerKeys"];
    return Promise.all(collections.map(async name => {
      const snap = await db.collection(name).get();
      return snap.docs.map(doc => [doc.id, doc.data()]).sort((a,b) => String(a[0]).localeCompare(String(b[0])));
    }));
  }
  for (const hasHomonym of [false, true]) {
    it(`approva manualmente senza creare profili, con omonimo: ${hasHomonym}`, async () => {
      if (hasHomonym) {
        const id = "homonym_" + testId;
        await tracked(`players/${id}`).set({competitionId, firstName:"Giovanni", lastName:"Allocca"});
        await tracked(`playerPrivateProfiles/${id}`).set({birthYear:1998});
      }
      const gid = guestId();
      await seedLineup([guest(gid, "Giovanni Allocca", {firstName:"Giovanni",lastName:"Allocca",role:"Portiere"})], {
        goalkeeperId:gid, goalkeeper:{kind:"guest",guestPlayerId:gid}, status:"published",
      });
      const registryBefore = await snapshotRegistry();
      const payload = {...common(),action:"approve_lineup_guest",guestId:gid,expectedGuestName:"Giovanni Allocca"};
      const preview = await post(registryPost,{...payload,identityPreview:true});
      expect(preview.status).toBe(200);
      expect(preview.body.code).toBe("IDENTITY_PREVIEW");
      expect((await lineupRef.get()).get("home.approvedGuestIds")).toEqual([]);
      expect(await snapshotRegistry()).toEqual(registryBefore);
      if (hasHomonym) {
        const ambiguous = await post(registryPost,payload);
        expect(ambiguous.status).toBe(409);
        const duplicate = await post(registryPost,{...payload,identity:{kind:"new",birthYear:1998}});
        expect(duplicate.status).toBe(409);
      }
      const approval = await post(registryPost,{...payload,identity:{kind:"new",birthYear:2000}});
      expect(approval.status).toBe(200);
      expect(approval.body.playerId).toBe("");
      expect(await snapshotRegistry()).toEqual(registryBefore);
      const side = (await lineupRef.get()).get("home");
      expect(side.approvedGuestIds).toEqual([gid]);
      expect(side.playerIds).toEqual([]);
      expect(side.guestPlayers).toEqual([expect.objectContaining({id:gid,birthYear:2000})]);
      expect(side.goalkeeperId).toBe(gid);
      expect((await requestRef.get()).get("approvedGuestIds")).toEqual([gid]);
      expect((await requestRef.get()).get("playerIds")).toEqual([]);
      // Explicit subsequent roster registration is still available.
      const registered = await post(registryPost,{...payload,action:"register_lineup_guest",identity:{kind:"new",birthYear:2000}});
      expect(registered.status).toBe(200);
      expect(typeof registered.body.playerId).toBe("string");
      expect(registered.body.playerId).not.toBe("");
      expect((await lineupRef.get()).get("home.playerIds")).toEqual([registered.body.playerId]);
      expect((await lineupRef.get()).get("home.guestPlayers")).toEqual([]);
      expect((await db.collection("seasonPlayers").where("seasonId","==",seasonId).get()).size).toBe(1);
    });
  }
  it("approva un nuovo nominativo senza omonimi anche senza scelta di identità", async () => {
    const gid = guestId();
    await seedLineup([guest(gid, "Giovanni Allocca", {firstName:"Giovanni",lastName:"Allocca",role:"Difensore"})]);
    const before = await snapshotRegistry();
    const response = await post(registryPost,{...common(),action:"approve_lineup_guest",guestId:gid,expectedGuestName:"Giovanni Allocca"});
    expect(response.status).toBe(200);
    expect(response.body.playerId).toBe("");
    expect(await snapshotRegistry()).toEqual(before);
    expect((await lineupRef.get()).get("home.approvedGuestIds")).toEqual([gid]);
  });

});
