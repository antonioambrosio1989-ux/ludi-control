import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { initializeApp, deleteApp, type App } from "firebase-admin/app";
import { getFirestore, Timestamp, type Firestore } from "firebase-admin/firestore";
import { writeFinalStageRosterDemo, editFinalStageRosterDemo } from "../src/services/final-stage/finalStageRosterDemo";
import { prepareShadowIndex, stageShadowIndex, shadowRowId } from "../src/services/player/playerMergeShadowIndex";
import { canApplyMergeInDemo, DEMO_PROJECT } from "../src/services/player/playerMergeSafety";
let app: App;
let db: Firestore;
const seasonId = "r44fs-season";
const teamId = "r44fs-team";
const row = (n: number) => ({ seasonId, teamId, playerId: `r44fs-p${n}`, role: "Attaccante", shirtNumber: n });
const roster = () => db.collection("finalStagePlayers").where("seasonId", "==", seasonId).get();
beforeAll(async () => {
  if (process.env.GCLOUD_PROJECT !== DEMO_PROJECT || !canApplyMergeInDemo(process.env, DEMO_PROJECT) ||
      !/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST || "")) throw new Error("SOLO EMULATORI DEMO");
  app = initializeApp({ projectId: DEMO_PROJECT }, "final-stage-roster-r44");
  db = getFirestore(app, "default");
  if (Reflect.get(db, "projectId") !== DEMO_PROJECT) throw new Error("Invalid project");
  expect(await db.listCollections()).toHaveLength(0);
  const batch = db.batch();
  batch.set(db.doc(`seasons/${seasonId}`), { synthetic: true, status: "draft" });
  batch.set(db.doc(`seasons/${seasonId}/teamEntries/${teamId}`), { teamId, status: "active" });
  for (let n = 1; n <= 35; n++) {
    batch.set(db.doc(`players/${row(n).playerId}`), { synthetic: true });
    batch.set(db.doc(`seasonPlayers/r44fs-r${n}`), { ...row(n), status: n === 35 ? "withdrawn" : "active", createdAt: Timestamp.now() });
  }
  await batch.commit();
});
afterAll(async () => { if (db) await db.terminate(); if (app) await deleteApp(app); });
describe("R4.4D Final Stage demo transaction", () => {
  it("imports 30 rows in one transaction", async () => {
    expect(await writeFinalStageRosterDemo(db, { seasonId, players: Array.from({ length: 30 }, (_, i) => row(i + 1)) })).toEqual({ created: 30, removed: 0 });
    expect((await roster()).size).toBe(30);
  });
  it("rejects duplicate imports and duplicate input", async () => {
    await expect(writeFinalStageRosterDemo(db, { seasonId, players: [row(1)] })).rejects.toThrow("FINAL_STAGE_DUPLICATE");
    await expect(writeFinalStageRosterDemo(db, { seasonId, players: [row(31), row(31)] })).rejects.toThrow("FINAL_STAGE_DUPLICATE");
    expect((await roster()).size).toBe(30);
  });
  it("rejects missing players and preserves the old roster", async () => {
    await expect(writeFinalStageRosterDemo(db, { seasonId, replaceTeamId: teamId, players: [row(999)] })).rejects.toThrow("PLAYER_MERGE_MISSING");
    expect((await roster()).size).toBe(30);
  });
  it("rejects tombstoned players even when their profile exists", async () => {
    const tombstone = db.doc(`playerMergeTombstones/${row(31).playerId}`);
    await tombstone.set({ synthetic: true });
    try {
      await expect(writeFinalStageRosterDemo(db, { seasonId, replaceTeamId: teamId, players: [row(31)] })).rejects.toThrow("PLAYER_MERGE_MISSING");
      expect((await roster()).size).toBe(30);
    } finally { await tombstone.delete(); }
  });
  it("rejects withdrawn membership", async () => {
    await expect(writeFinalStageRosterDemo(db, { seasonId, replaceTeamId: teamId, players: [row(35)] })).rejects.toThrow("FINAL_STAGE_INELIGIBLE");
    expect((await roster()).size).toBe(30);
  });
  it("rejects a held global mutex", async () => {
    const lock = db.doc("playerMergeLocks/global");
    await lock.set({ synthetic: true });
    try {
      await expect(writeFinalStageRosterDemo(db, { seasonId, replaceTeamId: teamId, players: [row(31)] })).rejects.toThrow("PLAYER_MERGE_BUSY");
      expect((await roster()).size).toBe(30);
    } finally { await lock.delete(); }
  });
  it("replaces a roster atomically", async () => {
    expect(await writeFinalStageRosterDemo(db, { seasonId, replaceTeamId: teamId, players: [row(31), row(32)] })).toEqual({ created: 2, removed: 30 });
    expect((await roster()).docs.map(d => d.get("playerId")).sort()).toEqual([row(31).playerId, row(32).playerId]);
  });
  it("serializes concurrent duplicate creation", async () => {
    const results = await Promise.allSettled([1, 2].map(() => writeFinalStageRosterDemo(db, { seasonId, players: [row(33)] })));
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect((await roster()).docs.filter(d => d.get("playerId") === row(33).playerId)).toHaveLength(1);
  });
  it("rejects non-synthetic IDs and oversize inputs", async () => {
    await expect(writeFinalStageRosterDemo(db, { seasonId: "real", players: [row(34)] })).rejects.toThrow("FINAL_STAGE_INVALID_REQUEST");
    await expect(writeFinalStageRosterDemo(db, { seasonId, players: Array.from({ length: 501 }, (_, i) => row(i)) })).rejects.toThrow("FINAL_STAGE_INVALID_REQUEST");
  });
  it("allows explicit active seasons", async () => {
    const season = db.doc(`seasons/${seasonId}`);
    await season.update({ status: "active" });
    try {
      expect(await writeFinalStageRosterDemo(db, { seasonId, players: [row(34)] })).toEqual({ created: 1, removed: 0 });
      expect((await roster()).docs.filter(d => d.get("playerId") === row(34).playerId)).toHaveLength(1);
    } finally { await season.update({ status: "draft" }); }
  });
  it.each(["completed", "unknown"])("rejects %s seasons without modifying the roster", async status => {
    const season = db.doc(`seasons/${seasonId}`);
    const before = (await roster()).docs.map(d => ({ id: d.id, data: d.data() }));
    await season.update({ status });
    try {
      await expect(writeFinalStageRosterDemo(db, { seasonId, replaceTeamId: teamId, players: [] })).rejects.toThrow("FINAL_STAGE_DEMO_SEASON_NOT_WRITABLE");
      expect((await roster()).docs.map(d => ({ id: d.id, data: d.data() }))).toEqual(before);
    } finally { await season.update({ status: "draft" }); }
  });
  it("preserves the demo restriction for finalStageClosed", async () => {
    const flag = "finalStageClosed";
    const season = db.doc(`seasons/${seasonId}`);
    const before = (await roster()).docs.map(d => ({ id: d.id, data: d.data() }));
    await season.update({ [flag]: true });
    try {
      await expect(writeFinalStageRosterDemo(db, { seasonId, replaceTeamId: teamId, players: [] })).rejects.toThrow("FINAL_STAGE_DEMO_SEASON_NOT_WRITABLE");
      expect((await roster()).docs.map(d => ({ id: d.id, data: d.data() }))).toEqual(before);
    } finally { await season.update({ [flag]: false }); }
  });

  it("imports 500 rows atomically with shadow disabled and rejects a 501-write replacement", async () => {
    const scaleSeason = "r44fs-scale-season";
    const scaleTeam = "r44fs-scale-team";
    const rows = Array.from({ length: 500 }, (_, i) => ({
      seasonId: scaleSeason, teamId: scaleTeam, playerId: `r44fs-scale-p${i}`, role: "Attaccante",
    }));
    const flag = process.env.LUDI_PLAYER_MERGE_V3_I5_DEMO;
    delete process.env.LUDI_PLAYER_MERGE_V3_I5_DEMO;
    try {
      await db.doc(`seasons/${scaleSeason}`).set({ synthetic: true, status: "active" });
      await db.doc(`seasons/${scaleSeason}/teamEntries/${scaleTeam}`).set({ teamId: scaleTeam, status: "active" });
      for (let offset = 0; offset < rows.length; offset += 200) {
        const batch = db.batch();
        for (const entry of rows.slice(offset, offset + 200)) {
          batch.set(db.doc(`players/${entry.playerId}`), { synthetic: true });
          batch.set(db.doc(`seasonPlayers/${entry.playerId}`), { ...entry, status: "active", createdAt: Timestamp.now() });
        }
        await batch.commit();
      }
      const query = db.collection("finalStagePlayers").where("seasonId", "==", scaleSeason);
      expect(await writeFinalStageRosterDemo(db, { seasonId: scaleSeason, players: rows })).toEqual({ created: 500, removed: 0 });
      const before = (await query.get()).docs.map(d => ({ id: d.id, data: d.data() }));
      expect(before).toHaveLength(500);
      await expect(writeFinalStageRosterDemo(db, { seasonId: scaleSeason, replaceTeamId: scaleTeam, players: [rows[0]] })).rejects.toThrow("FINAL_STAGE_ATOMIC_LIMIT");
      expect((await query.get()).docs.map(d => ({ id: d.id, data: d.data() }))).toEqual(before);
    } finally {
      if (flag === undefined) delete process.env.LUDI_PLAYER_MERGE_V3_I5_DEMO;
      else process.env.LUDI_PLAYER_MERGE_V3_I5_DEMO = flag;
    }
  });

  it("indexes an atomic replacement and rejects 250 shadow changes without altering data or revision", async () => {
    const shadowSeason = "r44fs-shadow-season";
    const shadowTeam = "r44fs-shadow-team";
    const rows = Array.from({ length: 249 }, (_, i) => ({
      seasonId: shadowSeason, teamId: shadowTeam, playerId: `r44fs-shadow-p${i}`, role: "Difensore",
    }));
    const flag = process.env.LUDI_PLAYER_MERGE_V3_I5_DEMO;
    process.env.LUDI_PLAYER_MERGE_V3_I5_DEMO = "true";
    try {
      const seed = db.batch();
      seed.set(db.doc(`seasons/${shadowSeason}`), { synthetic: true, status: "active" });
      seed.set(db.doc(`seasons/${shadowSeason}/teamEntries/${shadowTeam}`), { teamId: shadowTeam, status: "active" });
      for (const entry of rows) {
        seed.set(db.doc(`players/${entry.playerId}`), { synthetic: true });
        seed.set(db.doc(`seasonPlayers/${entry.playerId}`), { ...entry, status: "active", createdAt: Timestamp.now() });
      }
      await seed.commit();
      const query = db.collection("finalStagePlayers").where("seasonId", "==", shadowSeason);
      const revision = db.doc("playerMergeShadowIndexState/global");
      const index = db.collection("playerMergeShadowIndexRows");
      expect(await writeFinalStageRosterDemo(db, { seasonId: shadowSeason, players: [rows[0]] })).toEqual({ created: 1, removed: 0 });
      const old = (await query.get()).docs[0];
      expect((await index.where("documentPath", "==", old.ref.path).get()).size).toBe(1);
      const epoch = (await revision.get()).get("epoch");
      expect(await writeFinalStageRosterDemo(db, { seasonId: shadowSeason, replaceTeamId: shadowTeam, players: [rows[1]] })).toEqual({ created: 1, removed: 1 });
      const current = (await query.get()).docs[0];
      expect((await index.where("documentPath", "==", old.ref.path).get()).empty).toBe(true);
      const indexed = await index.where("documentPath", "==", current.ref.path).get();
      expect(indexed.size).toBe(1);
      expect(indexed.docs[0].get("authorization")).toBe(false);
      expect((await revision.get()).get("epoch")).toBe(epoch + 1);
      await writeFinalStageRosterDemo(db, { seasonId: shadowSeason, replaceTeamId: shadowTeam, players: [] });
      const beforeBulkEpoch = (await revision.get()).get("epoch");
      expect(await writeFinalStageRosterDemo(db, { seasonId: shadowSeason, players: rows })).toEqual({ created: 249, removed: 0 });
      const bulk = await query.get();
      expect(bulk.size).toBe(249);
      expect((await revision.get()).get("epoch")).toBe(beforeBulkEpoch + 1);
      const shadowRows = await db.getAll(...bulk.docs.map(d => index.doc(shadowRowId(d.ref.path))));
      for (let i = 0; i < bulk.size; i++) {
        expect(shadowRows[i].get("documentPath")).toBe(bulk.docs[i].ref.path);
        expect(shadowRows[i].get("authorization")).toBe(false);
        expect(shadowRows[i].updateTime?.isEqual(bulk.docs[i].updateTime!)).toBe(true);
      }
      const before = (await query.get()).docs.map(d => ({ id: d.id, data: d.data() }));
      const beforeRevision = (await revision.get()).data();
      const beforeIndex = (await index.get()).docs.map(d => ({ id: d.id, data: d.data() }));
      await expect(writeFinalStageRosterDemo(db, { seasonId: shadowSeason, replaceTeamId: shadowTeam, players: [rows[0]] })).rejects.toThrow("SHADOW_CHANGE_LIMIT");
      expect((await query.get()).docs.map(d => ({ id: d.id, data: d.data() }))).toEqual(before);
      expect((await revision.get()).data()).toEqual(beforeRevision);
      expect((await index.get()).docs.map(d => ({ id: d.id, data: d.data() }))).toEqual(beforeIndex);
      await expect(db.runTransaction(async tx => {
        const context = await prepareShadowIndex(db, tx);
        stageShadowIndex(db, tx, context, rows.slice(0, 151).map((_, i) => ({ path: `finalStagePlayers/r44fs-limit-${i}`, after: null })));
      })).rejects.toThrow("SHADOW_CHANGE_LIMIT");
      expect((await revision.get()).data()).toEqual(beforeRevision);
    } finally {
      if (flag === undefined) delete process.env.LUDI_PLAYER_MERGE_V3_I5_DEMO;
      else process.env.LUDI_PLAYER_MERGE_V3_I5_DEMO = flag;
    }
  });

  it("edits an existing registration without changing its identity or creation date", async () => {
    const original = (await roster()).docs.find(d => d.get("playerId") === row(31).playerId)!;
    const before = original.data();
    expect(await editFinalStageRosterDemo(db, { action: "update", seasonId, finalStagePlayerId: original.id, expectedPlayerId: row(31).playerId,
      teamId, role: "Difensore", shirtNumber: 99 })).toEqual({ updated: 1, removed: 0 });
    const after = (await original.ref.get()).data()!;
    expect(after).toMatchObject({ playerId: before.playerId, seasonId, teamId, role: "Difensore", shirtNumber: 99,
      createdAt: before.createdAt });
  });
  it("rejects an ineligible team move and preserves the registration", async () => {
    const original = (await roster()).docs.find(d => d.get("playerId") === row(31).playerId)!;
    const otherTeam = "r44fs-other-team";
    await db.doc(`seasons/${seasonId}/teamEntries/${otherTeam}`).set({ status: "active" });
    await expect(editFinalStageRosterDemo(db, { action: "update", seasonId, finalStagePlayerId: original.id, expectedPlayerId: row(31).playerId,
      teamId: otherTeam, role: "Difensore" })).rejects.toThrow("FINAL_STAGE_INELIGIBLE");
    expect((await original.ref.get()).data()).toEqual(original.data());
  });
  it("rejects editing a tombstoned identity", async () => {
    const original = (await roster()).docs.find(d => d.get("playerId") === row(31).playerId)!;
    const tombstone = db.doc(`playerMergeTombstones/${row(31).playerId}`);
    await tombstone.set({ synthetic: true });
    try {
      await expect(editFinalStageRosterDemo(db, { action: "update", seasonId, finalStagePlayerId: original.id, expectedPlayerId: row(31).playerId,
        teamId, role: "Portiere" })).rejects.toThrow("PLAYER_MERGE_MISSING");
      expect((await original.ref.get()).data()).toEqual(original.data());
    } finally { await tombstone.delete(); }
  });
  it("blocks registration removal under the global mutex", async () => {
    const original = (await roster()).docs.find(d => d.get("playerId") === row(31).playerId)!;
    const lock = db.doc("playerMergeLocks/global");
    await lock.set({ synthetic: true });
    try {
      await expect(editFinalStageRosterDemo(db, { action: "remove", seasonId, finalStagePlayerId: original.id, expectedPlayerId: row(31).playerId }))
        .rejects.toThrow("PLAYER_MERGE_BUSY");
      expect((await original.ref.get()).data()).toEqual(original.data());
    } finally { await lock.delete(); }
  });
  it.each(["update", "remove"] as const)("rejects stale identity on %s and preserves data and shadow revision", async action => {
    const original = (await roster()).docs.find(d => d.get("playerId") === row(31).playerId)!;
    const flag = process.env.LUDI_PLAYER_MERGE_V3_I5_DEMO;
    process.env.LUDI_PLAYER_MERGE_V3_I5_DEMO = "true";
    try {
      const revision = db.doc("playerMergeShadowIndexState/global");
      const index = db.collection("playerMergeShadowIndexRows");
      const beforeRevision = (await revision.get()).data();
      const beforeIndex = (await index.get()).docs.map(d => ({ id: d.id, data: d.data() }));
      const base = { seasonId, finalStagePlayerId: original.id, expectedPlayerId: row(32).playerId };
      await expect(editFinalStageRosterDemo(db, action === "update"
        ? { ...base, action, teamId, role: "Portiere" }
        : { ...base, action })).rejects.toThrow("FINAL_STAGE_STALE_IDENTITY");
      expect((await original.ref.get()).data()).toEqual(original.data());
      expect((await revision.get()).data()).toEqual(beforeRevision);
      expect((await index.get()).docs.map(d => ({ id: d.id, data: d.data() }))).toEqual(beforeIndex);
    } finally {
      if (flag === undefined) delete process.env.LUDI_PLAYER_MERGE_V3_I5_DEMO;
      else process.env.LUDI_PLAYER_MERGE_V3_I5_DEMO = flag;
    }
  });

  it("removes a synthetic registration and its shadow row atomically without deleting the profile", async () => {
    const original = (await roster()).docs.find(d => d.get("playerId") === row(31).playerId)!;
    const flag = process.env.LUDI_PLAYER_MERGE_V3_I5_DEMO;
    process.env.LUDI_PLAYER_MERGE_V3_I5_DEMO = "true";
    try {
      const index = db.collection("playerMergeShadowIndexRows").where("documentPath", "==", original.ref.path);
      await editFinalStageRosterDemo(db, { action: "update", seasonId, finalStagePlayerId: original.id, expectedPlayerId: row(31).playerId,
        teamId, role: "Difensore" });
      expect((await index.get()).size).toBe(1);
      expect(await editFinalStageRosterDemo(db, { action: "remove", seasonId, finalStagePlayerId: original.id, expectedPlayerId: row(31).playerId }))
        .toEqual({ updated: 0, removed: 1 });
      expect((await original.ref.get()).exists).toBe(false);
      expect((await index.get()).empty).toBe(true);
      expect((await db.doc(`players/${row(31).playerId}`).get()).exists).toBe(true);
    } finally {
      if (flag === undefined) delete process.env.LUDI_PLAYER_MERGE_V3_I5_DEMO;
      else process.env.LUDI_PLAYER_MERGE_V3_I5_DEMO = flag;
    }
  });

  it("allows all four roster operations after regular season closure, but not final stage closure", async () => {
    const closedSeason = "r44fs-regular-closed";
    const closedTeam = "r44fs-closed-team";
    const entry = { ...row(1), seasonId: closedSeason, teamId: closedTeam };
    const season = db.doc(`seasons/${closedSeason}`);
    await season.set({ synthetic: true, status: "active", regularSeasonClosed: true, finalStageClosed: false });
    await season.collection("teamEntries").doc(closedTeam).set({ teamId: closedTeam, status: "active" });
    await db.doc("seasonPlayers/r44fs-closed-membership").set({ ...entry, status: "active", createdAt: Timestamp.now() });
    const query = db.collection("finalStagePlayers").where("seasonId", "==", closedSeason);
    await writeFinalStageRosterDemo(db, { seasonId: closedSeason, players: [entry] });
    expect((await query.get()).size).toBe(1);
    await writeFinalStageRosterDemo(db, { seasonId: closedSeason, replaceTeamId: closedTeam, players: [entry] });
    const registration = (await query.get()).docs[0];
    const identity = { seasonId: closedSeason, finalStagePlayerId: registration.id, expectedPlayerId: entry.playerId };
    await editFinalStageRosterDemo(db, { ...identity, action: "update", teamId: closedTeam, role: "Difensore" });
    expect((await registration.ref.get()).get("role")).toBe("Difensore");
    await season.update({ finalStageClosed: true });
    await expect(editFinalStageRosterDemo(db, { ...identity, action: "remove" })).rejects.toThrow("FINAL_STAGE_DEMO_SEASON_NOT_WRITABLE");
    await expect(editFinalStageRosterDemo(db, { ...identity, action: "update", teamId: closedTeam, role: "Portiere" })).rejects.toThrow("FINAL_STAGE_DEMO_SEASON_NOT_WRITABLE");
    expect((await registration.ref.get()).get("role")).toBe("Difensore");
    await season.update({ finalStageClosed: false });
    await editFinalStageRosterDemo(db, { ...identity, action: "remove" });
    expect((await query.get()).empty).toBe(true);
  });

  it("accepts legacy team documents whose ID supplies the missing teamId", async () => {
    const legacySeason = "r44fs-legacy-team-season";
    const legacyTeam = "r44fs-legacy-team";
    const entry = { ...row(1), seasonId: legacySeason, teamId: legacyTeam };
    const season = db.doc(`seasons/${legacySeason}`);
    await season.set({ synthetic: true, status: "active" });
    await season.collection("teamEntries").doc(legacyTeam).set({ status: "active" });
    await db.doc("seasonPlayers/r44fs-legacy-team-membership").set({ ...entry, status: "active", createdAt: Timestamp.now() });
    expect(await writeFinalStageRosterDemo(db, { seasonId: legacySeason, players: [entry] })).toEqual({ created: 1, removed: 0 });
    expect(await writeFinalStageRosterDemo(db, { seasonId: legacySeason, replaceTeamId: legacyTeam, players: [entry] })).toEqual({ created: 1, removed: 1 });
  });

});

describe("M04E4E3A - protezione B2 rose finali", () => {
  it("blocca import, sostituzione, modifica e rimozione; consente dopo rimozione marker", async () => {
    const marker = db.doc("individualPlayerSeasonTombstones/sp_" + Buffer.from(JSON.stringify([seasonId,row(32).playerId])).toString("base64url"));
    await marker.set({synthetic:true});
    try {
      await expect(writeFinalStageRosterDemo(db,{seasonId,players:[row(31),row(32)]})).rejects.toThrow("INDIVIDUAL_SEASON_ARCHIVED");
      expect((await roster()).size).toBe(0);
    } finally {await marker.delete();}
    expect(await writeFinalStageRosterDemo(db,{seasonId,players:[row(32)]})).toEqual({created:1,removed:0});
    const reg=(await roster()).docs[0];
    const identity={seasonId,finalStagePlayerId:reg.id,expectedPlayerId:row(32).playerId};
    await marker.set({synthetic:true});
    try {
      await expect(writeFinalStageRosterDemo(db,{seasonId,replaceTeamId:teamId,players:[row(31)]})).rejects.toThrow("INDIVIDUAL_SEASON_ARCHIVED");
      await expect(editFinalStageRosterDemo(db,{...identity,action:"update",teamId,role:"Difensore"})).rejects.toThrow("INDIVIDUAL_SEASON_ARCHIVED");
      await expect(editFinalStageRosterDemo(db,{...identity,action:"remove"})).rejects.toThrow("INDIVIDUAL_SEASON_ARCHIVED");
      expect((await roster()).docs.map(d=>d.id)).toEqual([reg.id]);
    } finally {await marker.delete();}
    expect(await editFinalStageRosterDemo(db,{...identity,action:"remove"})).toEqual({updated:0,removed:1});
  });
});
