/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-unused-vars */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");
const crypto = require("node:crypto");

const host = process.env.FIRESTORE_EMULATOR_HOST || "";
const project = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || "";
if (!/^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(host) || !project.startsWith("demo-")) {
  throw new Error("TEST INTERROTTO: richiesti FIRESTORE_EMULATOR_HOST locale e progetto demo-; nessuna connessione produzione.");
}
const { initializeApp, getApps } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
if (!getApps().length) initializeApp({ projectId: project });
const db = getFirestore(getApps()[0], "default");
const sent = [];
const responses = [];
const messaging = { sendEachForMulticast: async (payload) => {
  sent.push(payload);
  const reply = responses.shift();
  if (reply instanceof Error) throw reply;
  const items = reply ?? payload.tokens.map(() => ({ success: true }));
  assert.equal(items.length, payload.tokens.length);
  return { responses: items };
}};
const modulePath = path.resolve(__dirname, "index.js");
const load = Module._load;
let functions;
try {
  Module._load = function(request, parent, main) {
    if (request === "firebase-functions/v2/firestore") {
      return { onDocumentCreated: (_config, callback) => callback };
    }
    if (request === "firebase-admin/messaging") {
      return { getMessaging: () => messaging };
    }
    return load.apply(this, arguments);
  };
  delete require.cache[require.resolve(modulePath)];
  functions = require(modulePath);
} finally { Module._load = load; }
function event(id, data, kind="suggestionId") {
  return { params: { [kind]: id }, data: { data: () => data } };
}
const suffix = `${process.pid}_${crypto.randomBytes(5).toString("hex")}`;
const seasonId = `s_${suffix}`;
const teamId = `t_${suffix}`;
const adminUid = `admin_${suffix}`;
const otherUid = `user_${suffix}`;
const base = { status: "pending", name: "Auricchio Antonio", teamName: "Oxford", seasonId, teamId };
async function put(p, value) { await db.doc(p).set(value); }
async function read(p) { const snap = await db.doc(p).get(); return snap.data(); }
async function seedUsers(extra = false) {
  await Promise.all([
    put(`admins/${adminUid}`, { active: true }),
    put(`admins/${otherUid}`, { active: false }),
    put(`users/${adminUid}/settings/preferences`, { notificationsEnabled: true }),
    put(`users/${otherUid}/settings/preferences`, { notificationsEnabled: true }),
    put(`pushInstallations/token_${suffix}_a`, { uid: adminUid, fid: `DUMMY_A_${suffix}` }),
    put(`pushInstallations/token_${suffix}_b`, { uid: otherUid, fid: `DUMMY_B_${suffix}` }),
  ]);
  if (extra) await put(`pushInstallations/token_${suffix}_c`, { uid: adminUid, fid: `DUMMY_C_${suffix}` });
}

test("Firestore Emulator: admin autorizzato, notifica e deduplica persistente", async () => {
  await seedUsers();
  const id = `one_${suffix}`;
  await put(`lineupRosterSuggestions/${id}`, base);
  await functions.notifyNewLineupRosterSuggestion(event(id, base));
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].tokens, [`DUMMY_A_${suffix}`]);
  assert.equal((await read(`lineupSuggestionPushDeliveries/${id}`)).status, "completed");
  await functions.notifyNewLineupRosterSuggestion(event(id, base));
  assert.equal(sent.length, 1);
  await db.doc(`lineupRosterSuggestions/${id}`).update({status: "approved"});
});

test("Firestore Emulator: errore temporaneo e ripresa senza rispedire ai destinatari riusciti", async () => {
  await seedUsers(true);
  const id = `retry_${suffix}`;
  responses.push([{ success: true }, { success: false, error: { code: "messaging/server-unavailable" } }]);
  await assert.rejects(() => functions.notifyNewLineupRosterSuggestion(event(id, base)), /temporaneamente falliti/);
  assert.equal((await read(`lineupSuggestionPushDeliveries/${id}`)).status, "retry_pending");
  const count = sent.length;
  await functions.notifyNewLineupRosterSuggestion(event(id, base));
  assert.equal(sent.length, count + 1);
  assert.deepEqual(sent.at(-1).tokens, [`DUMMY_C_${suffix}`]);
  assert.equal((await read(`lineupSuggestionPushDeliveries/${id}`)).status, "completed");
});

test("Firestore Emulator: modifica nome poi approvazione chiude soltanto la segnalazione corretta", async () => {
  const id = `resolve_${suffix}`;
  await put(`lineupRosterSuggestions/${id}`, { ...base, matchId: `match_${suffix}`, guestId: `guest_${suffix}` });
  await put(`lineupRosterSuggestions/unrelated_${suffix}`, { ...base, name: "Un Altro" });
  await functions.resolveLineupRosterSuggestion(event(`edit_name_${suffix}`, {
    action: "rename_guest", seasonId, teamId, matchId: `match_${suffix}`,
    guestId: `guest_${suffix}`, previousGuestName: "Auricchio Antonio", nextGuestName: "Auricchio Andrea",
  }, "editId"));
  assert.equal((await read(`lineupRosterSuggestions/${id}`)).name, "Auricchio Andrea");
  assert.equal((await read(`lineupRosterSuggestions/${id}`)).status, "pending");
  await functions.resolveLineupRosterSuggestion(event(`edit_approve_${suffix}`, {
    action: "approve_guest", seasonId, teamId, matchId: `match_${suffix}`,
    guestId: `guest_${suffix}`, guestName: "Auricchio Andrea",
  }, "editId"));
  assert.equal((await read(`lineupRosterSuggestions/${id}`)).status, "match_only");
  assert.equal((await read(`lineupRosterSuggestions/unrelated_${suffix}`)).status, "pending");
});

test("Firestore Emulator: segnalazioni ambigue non vengono risolte", async () => {
  const a = `ambig_a_${suffix}`, b = `ambig_b_${suffix}`;
  await put(`lineupRosterSuggestions/${a}`, base);
  await put(`lineupRosterSuggestions/${b}`, base);
  await functions.resolveLineupRosterSuggestion(event(`edit_ambig_${suffix}`, {
    action: "delete_guest", seasonId, teamId, guestName: "Auricchio Antonio",
  }, "editId"));
  assert.equal((await read(`lineupRosterSuggestions/${a}`)).status, "pending");
  assert.equal((await read(`lineupRosterSuggestions/${b}`)).status, "pending");
});


test("Firestore Emulator: blocco Player Merge respinge la risoluzione e consente il retry", async () => {
  const id = `guard_${suffix}`;
  const guestId = `guard_guest_${suffix}`;
  const matchId = `guard_match_${suffix}`;
  const ref = db.doc("playerMergeLocks/global");
  const guardSeasonId = `guard_season_${suffix}`;
  const guardTeamId = `guard_team_${suffix}`;
  await put(`lineupRosterSuggestions/${id}`, { ...base, seasonId: guardSeasonId, teamId: guardTeamId, matchId, guestId });
  const edit = event(`guard_edit_${suffix}`, { action: "approve_guest", seasonId: guardSeasonId, teamId: guardTeamId, matchId, guestId, guestName: base.name }, "editId");
  await ref.create({ token: "demo" });
  try {
    await assert.rejects(() => functions.resolveLineupRosterSuggestion(edit), /PLAYER_MERGE_BUSY/);
    assert.equal((await read(`lineupRosterSuggestions/${id}`)).status, "pending");
  } finally { await ref.delete(); }
  await functions.resolveLineupRosterSuggestion(edit);
  assert.equal((await read(`lineupRosterSuggestions/${id}`)).status, "match_only");
});


test("I12: actual suggestion trigger indexes post-images, blocks during merge, ignores replay and refuses corrupt revision", async () => {
  assert.equal(project, "demo-ludi-player-merge-v3");
  assert.equal(host, "127.0.0.1:8188");
  const flags = { NODE_ENV: "test", LUDI_PLAYER_MERGE_ENABLED: "true", LUDI_PLAYER_MERGE_V3_DEMO: "true", LUDI_PLAYER_MERGE_V3_I5_DEMO: "true" };
  const previous = Object.fromEntries(Object.keys(flags).map(k => [k, process.env[k]]));
  Object.assign(process.env, flags);
  const revision = db.doc("playerMergeShadowIndexState/global");
  const lock = db.doc("playerMergeLocks/global");
  const hash = (domain, value) => crypto.createHash("sha256").update(domain + "\0" + value).digest("hex");
  const revisionBefore = await revision.get();
  const rows = [];
  try {
    for (const action of ["rename_guest", "approve_guest", "register_lineup_guest", "delete_guest"]) {
      const id = `i12_${action}_${suffix}`;
      const p = `lineupRosterSuggestions/${id}`;
      const playerId = `player_${suffix}`;
      const row = db.doc(`playerMergeShadowIndexRows/${hash("path", p)}`);
      rows.push(row);
      const seed = { ...base, seasonId: id, teamId, matchId: id, guestId: id, playerId };
      await put(p, seed);
      const edit = event(`edit_${id}`, { action, seasonId: id, teamId, matchId: id, guestId: id, guestName: seed.name, previousGuestName: seed.name, nextGuestName: "Nuovo Nome" }, "editId");
      const prior = (await revision.get()).data()?.epoch ?? 0;
      await lock.create({ token: "i12" });
      try {
        await assert.rejects(() => functions.resolveLineupRosterSuggestion(edit), /PLAYER_MERGE_BUSY/);
        assert.equal((await read(p)).status, "pending");
        assert.equal((await row.get()).exists, false);
        assert.equal((await revision.get()).data()?.epoch ?? 0, prior);
      } finally { await lock.delete(); }
      await functions.resolveLineupRosterSuggestion(edit);
      const doc = await db.doc(p).get(), indexed = await row.get();
      assert.equal(indexed.get("epoch"), prior + 1);
      assert.equal(indexed.get("coverage"), "partial");
      assert.equal(indexed.get("authorization"), false);
      assert.equal(indexed.get("documentPath"), p);
      assert.equal(indexed.get("playerKeys").includes(hash("identity", playerId)), true);
      assert.equal(indexed.updateTime.isEqual(doc.updateTime), true);
      assert.equal(doc.get("status"), ({rename_guest:"pending",approve_guest:"match_only",register_lineup_guest:"approved",delete_guest:"dismissed"})[action]);
      if (action === "rename_guest") assert.equal(doc.get("name"), "Nuovo Nome");
      await functions.resolveLineupRosterSuggestion(edit);
      assert.equal((await revision.get()).get("epoch"), prior + 1);
    }
    const id = `i12_bad_${suffix}`, p = `lineupRosterSuggestions/${id}`;
    await put(p, { ...base, seasonId: id, matchId: id, guestId: id });
    const row = db.doc(`playerMergeShadowIndexRows/${hash("path", p)}`);
    rows.push(row);
    await revision.set({version:"invalid",epoch:1});
    await assert.rejects(() => functions.resolveLineupRosterSuggestion(event(`edit_${id}`, {action:"delete_guest",seasonId:id,teamId,matchId:id,guestId:id,guestName:base.name}, "editId")), /SHADOW_REVISION_INVALID/);
    assert.equal((await read(p)).status, "pending");
    assert.equal((await row.get()).exists, false);
  } finally {
    if (revisionBefore.exists) await revision.set(revisionBefore.data()); else await revision.delete();
    for (const row of rows) await row.delete();
    for (const [k,v] of Object.entries(previous)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});
