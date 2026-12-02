import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import type { App } from "firebase-admin/app";
import type { Firestore } from "firebase-admin/firestore";

// Fresh isolated emulator; the real application route and transaction are used.
// Only authentication and Firebase initialization are replaced.
const projectId = "demo-ludi-player-merge-v3";
let db: Firestore;
let app: App;
let mergePost: typeof import("@/app/api/admin/player-merge/route").POST;
let awardsPost: typeof import("@/app/api/admin/matchweek-awards/route").POST;
let shadow: typeof import("@/src/services/player/playerMergeShadowIndex");
vi.mock("server-only", () => ({}));
vi.mock("@/src/lib/requireAdminApi", () => ({requireAdminApi: async (request: Request) => {
  if (request.headers.get("authorization") !== "Bearer demo") throw new Error("FORBIDDEN");
  return {uid: "demo-admin"};
}}));
vi.mock("@/src/lib/firebaseAdmin", () => ({get adminDb() { return db; }, adminAuth: {verifyIdToken: async (token: string) => {if (token !== "demo") throw new Error("FORBIDDEN"); return {uid: "demo-admin"};}}}));

beforeAll(async () => {
  if (process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:8188" || process.env.GCLOUD_PROJECT !== projectId)
    throw new Error("EMULATORE DEMO OBBLIGATORIO");
  vi.stubEnv("LUDI_PLAYER_MERGE_ENABLED", "true");
  vi.stubEnv("LUDI_PLAYER_MERGE_V3_DEMO", "true");
  vi.stubEnv("LUDI_PLAYER_MERGE_V3_I5_DEMO", "true");
  const {initializeApp} = await import("firebase-admin/app");
  const {getFirestore} = await import("firebase-admin/firestore");
  app = initializeApp({projectId}, "player-merge-v3-i5-demo");
  db = getFirestore(app, "default");
  mergePost = (await import("@/app/api/admin/player-merge/route")).POST;
  awardsPost = (await import("@/app/api/admin/matchweek-awards/route")).POST;
  shadow = await import("@/src/services/player/playerMergeShadowIndex");
});
afterAll(async () => {
  vi.unstubAllEnvs();
  if (db) await db.terminate();
  if (app) await (await import("firebase-admin/app")).deleteApp(app);
});
async function call(post: typeof mergePost, body: Record<string, unknown>) {
  const response = await post(new Request("http://localhost/api/admin/demo", {
    method: "POST", headers: {"Content-Type": "application/json", Authorization: "Bearer demo"}, body: JSON.stringify(body),
  }) as NextRequest);
  return {status: response.status, data: await response.json()};
}
const registryKey = (season: string, player: string) => "sp_" + Buffer.from(JSON.stringify([season, player])).toString("base64url");

it("I5 actual routes: awards revise index; merge and restore are atomic; bypass references still block", async () => {
  const tag = randomUUID(), target = `t_${tag}`, source = `s_${tag}`, other = `o_${tag}`, season = `season_${tag}`;
  const rosterPath = `seasonPlayers/roster_${tag}`, reportPath = `matchReports/report_${tag}`;
  const awardSeason = `award_${tag}`, awardPath = `matchweekAwards/${awardSeason}-mw1`;
  const profiles = {firstName: "Mario", lastName: "Rossi", competitionId: "demo"};
  await Promise.all([
    db.doc(`players/${target}`).set(profiles), db.doc(`players/${source}`).set(profiles), db.doc(`players/${other}`).set(profiles),
    db.doc(`playerPrivateProfiles/${source}`).set({birthYear: 1990}),
    db.doc(rosterPath).set({seasonId: season, playerId: source, teamId: "team", role: "Portiere", status: "active"}),
    db.doc(`seasonPlayerKeys/${registryKey(season, source)}`).set({seasonId: season, playerId: source, seasonPlayerId: `roster_${tag}`}),
    db.doc(reportPath).set({players: [{playerId: source, goals: 2}]}),
  ]);
  const row = (path: string) => db.collection(shadow.SHADOW_ROWS).doc(shadow.shadowRowId(path));
  const preview = () => call(mergePost, {action: "preview", targetPlayerId: target, sourcePlayerId: source});
  const apply = (planDigest: string) => call(mergePost, {action: "apply", targetPlayerId: target, sourcePlayerId: source, planDigest});
  const restore = (action: string, auditId: string, restoreDigest?: string) => call(mergePost, {action, auditId, restoreDigest, confirmation: "RIPRISTINA"});
  const lineup = {goalkeeperPlayerId: null, defenderPlayerIds: [], forwardPlayerIds: [], outfieldPlayerIds: []};
  const award = () => call(awardsPost, {seasonId: awardSeason, matchweek: 1, suggestedMvpPlayerId: other,
    suggestedLineup: lineup, confirmedLineup: lineup, confirmedTeamOfWeekPlayers: [], status: "draft"});

  // An uninstrumented new document is invisible to the shadow index. The old
  // exhaustive safety scan MUST still detect it; the index cannot authorize.
  const unknown = db.doc(`i5External/missing_${tag}/nested/ref`);
  await unknown.set({playerId: source});
  expect((await shadow.lookupShadowReferences(db, source)).paths).toEqual([]);
  expect((await preview()).status).toBe(409);
  await unknown.delete();
  const first = await preview(); expect(first.status, JSON.stringify(first.data)).toBe(200);
  expect(await shadow.readShadowRevision(db)).toBe(0);
  const a = await award(); expect(a.status, JSON.stringify(a.data)).toBe(200);
  expect(await shadow.readShadowRevision(db)).toBe(1);
  expect((await shadow.lookupShadowReferences(db, other)).paths).toContain(awardPath);
  expect((await apply(first.data.planDigest)).status).toBe(409);
  expect((await db.doc(`players/${source}`).get()).exists).toBe(true);
  expect((await row(rosterPath).get()).exists).toBe(false);
  expect(await shadow.readShadowRevision(db)).toBe(1);

  const fresh = await preview(); expect(fresh.status, JSON.stringify(fresh.data)).toBe(200);
  const result = await apply(fresh.data.planDigest); expect(result.status, JSON.stringify(result.data)).toBe(200);
  expect(await shadow.readShadowRevision(db)).toBe(2);
  expect((await db.doc(`players/${source}`).get()).exists).toBe(false);
  expect((await row(`players/${source}`).get()).exists).toBe(false);
  const indexedTarget = await shadow.lookupShadowReferences(db, target);
  expect(indexedTarget.paths).toEqual(expect.arrayContaining([rosterPath, reportPath, `players/${target}`]));
  expect(indexedTarget.authorization).toBe(false);
  expect(indexedTarget.coverage).toBe("partial");
  expect((await shadow.lookupShadowReferences(db, source)).paths).not.toContain(rosterPath);
  expect((await row(rosterPath).get()).updateTime?.isEqual((await db.doc(rosterPath).get()).updateTime!)).toBe(true);

  // Revision changes from another instrumented writer invalidate a restore plan.
  const rp = await restore("restore-preview", result.data.auditId); expect(rp.status, JSON.stringify(rp.data)).toBe(200);
  const a2 = await award(); expect(a2.status, JSON.stringify(a2.data)).toBe(200);
  expect(await shadow.readShadowRevision(db)).toBe(3);
  expect((await restore("restore-apply", result.data.auditId, rp.data.restoreDigest)).status).toBe(409);
  expect((await db.doc(`players/${source}`).get()).exists).toBe(false);
  const freshRestore = await restore("restore-preview", result.data.auditId); expect(freshRestore.status, JSON.stringify(freshRestore.data)).toBe(200);
  const restored = await restore("restore-apply", result.data.auditId, freshRestore.data.restoreDigest); expect(restored.status, JSON.stringify(restored.data)).toBe(200);
  expect(await shadow.readShadowRevision(db)).toBe(4);
  expect((await db.doc(`players/${source}`).get()).exists).toBe(true);
  expect((await db.doc(rosterPath).get()).get("playerId")).toBe(source);
  expect((await shadow.lookupShadowReferences(db, source)).paths).toEqual(expect.arrayContaining([rosterPath, reportPath, `players/${source}`]));
  expect((await shadow.lookupShadowReferences(db, target)).paths).not.toContain(rosterPath);
  await db.doc(reportPath).update({players: [{playerId: source, goals: 99}]});
  await expect(shadow.lookupShadowReferences(db, source)).rejects.toThrow("SHADOW_INDEX_DRIFT");
}, 180000);

it("I5 real Firestore transaction: abort after staging rolls back both index and document", async () => {
  const path = `i5Abort/row_${randomUUID()}`;
  const before = await shadow.readShadowRevision(db);
  await expect(db.runTransaction(async tx => {
    const context = await shadow.prepareShadowIndex(db, tx, before);
    shadow.stageShadowIndex(db, tx, context, [{path, after: {value: 1}}]);
    tx.create(db.doc(path), {value: 1});
    throw new Error("I5_FORCED_ABORT");
  })).rejects.toThrow("I5_FORCED_ABORT");
  expect((await db.doc(path).get()).exists).toBe(false);
  expect((await db.collection(shadow.SHADOW_ROWS).doc(shadow.shadowRowId(path)).get()).exists).toBe(false);
  expect(await shadow.readShadowRevision(db)).toBe(before);
});

it("I6 real report API: drafts, publication, history, MVP photo and candidate path filtering", async () => {
  const post = (await import("@/app/api/admin/match-report/route")).POST;
  const tag = randomUUID(), seasonId = `season_${tag}`, matchId = `match_${tag}`, playerId = `unregistered_${tag}`;
  const identity = {seasonId, homeTeamId: "home", awayTeamId: "away"};
  await db.doc(`seasons/${seasonId}`).set({status: "active"});
  const report = {matchId, status: "played", homeScore: 1, awayScore: 0, homePresentPlayerIds: [playerId], awayPresentPlayerIds: [], performances: {}, goals: [], mvpPlayerId: playerId};
  expect((await db.doc(`players/${playerId}`).get()).exists).toBe(false);
  for (const phase of ["regular", "final"] as const) {
    const matchPath = `${phase === "regular" ? "matches" : "finalStageMatches"}/${matchId}`;
    const reportPath = `${phase === "regular" ? "matchReports" : "finalStageMatchReports"}/${matchId}`;
    await db.doc(matchPath).set({...identity, status: "finished"});
    const draftPath = `matchReportDrafts/${phase}_${matchId}`;
    await db.doc(draftPath).set({playerId});
    const body = {phase, matchId, report, expectedMatch: identity};
    const before = (await shadow.readShadowRevision(db))!;
    const draft = await call(post, {...body, action: "draft"});
    expect(draft.status, JSON.stringify(draft.data)).toBe(200);
    expect(await shadow.readShadowRevision(db)).toBe(before + 1);
    expect((await shadow.lookupShadowReferences(db, playerId)).paths).toContain(reportPath);
    const published = await call(post, {...body, action: "publish", expectedVersion: 1});
    expect(published.status, JSON.stringify(published.data)).toBe(200);
    expect(await shadow.readShadowRevision(db)).toBe(before + 2);
    expect((await db.doc(draftPath).get()).exists).toBe(false);
    for (const path of [reportPath, `${reportPath}/versions/1`, matchPath, `matchPublicationJobs/${phase}_${matchId}`]) {
      const doc = await db.doc(path).get();
      const row = await db.collection(shadow.SHADOW_ROWS).doc(shadow.shadowRowId(path)).get();
      expect(row.updateTime?.isEqual(doc.updateTime!)).toBe(true);
    }
    expect((await shadow.lookupShadowReferences(db, playerId)).paths).toContain(`${reportPath}/versions/1`);
    if (phase === "regular") {
      const photo = await call(post, {...body, action: "mvp-photo", expectedMvpPlayerId: playerId, expectedVersion: 1, photoUrl: "https://example.test/mvp.jpg"});
      expect(photo.status, JSON.stringify(photo.data)).toBe(200);
      expect(await shadow.readShadowRevision(db)).toBe(before + 3);
      expect((await db.doc(reportPath).get()).get("data.mvpPhotoUrl")).toBe("https://example.test/mvp.jpg");
    }
  }
  const embedded = `abcdefghi_${tag}`, collision = `abcdefghZ_${tag}`;
  const path = `i6Paths/prefix_${embedded}_suffix`;
  await db.runTransaction(async tx => {
    const context = await shadow.prepareShadowIndex(db, tx);
    shadow.stageShadowIndex(db, tx, context, [{path, after: {score: 1}}]);
    tx.create(db.doc(path), {score: 1});
  });
  expect((await shadow.lookupShadowReferences(db, embedded)).paths).toContain(path);
  expect((await shadow.lookupShadowReferences(db, collision)).paths).not.toContain(path);
  expect((await shadow.lookupShadowReferences(db, "abc")).paths).toContain(path);
}, 180000);


it("I7 actual Hall of Champions API: create, update, delete and archive restore", async () => {
  const post = (await import("@/app/api/admin/hall-of-champions/route")).POST;
  const {HISTORICAL_ARCHIVE_LOCK_PATH} = await import("@/src/services/season/historicalArchiveLock");
  const tag = randomUUID(), first = `champ_${tag}`, second = `runner_${tag}`;
  const data = {seasonName: "2026-27", competitionName: "Demo", championTeamName: "Home", runnerUpTeamName: "Away", championScore: 2, runnerUpScore: 1, roster: [{playerId: first}], finalGoals: []};
  const epoch = (await shadow.readShadowRevision(db))!;
  const created = await call(post, {action: "create", data});
  expect(created.status, JSON.stringify(created.data)).toBe(200);
  const id = created.data.id, path = `hallOfChampions/${id}`;
  const row = db.collection(shadow.SHADOW_ROWS).doc(shadow.shadowRowId(path));
  expect(await shadow.readShadowRevision(db)).toBe(epoch + 1);
  expect((await shadow.lookupShadowReferences(db, first)).paths).toContain(path);
  const changed = await call(post, {action: "update", id, data: {...data, roster: [{playerId: second}]}});
  expect(changed.status, JSON.stringify(changed.data)).toBe(200);
  expect(await shadow.readShadowRevision(db)).toBe(epoch + 2);
  expect((await shadow.lookupShadowReferences(db, first)).paths).not.toContain(path);
  expect((await shadow.lookupShadowReferences(db, second)).paths).toContain(path);
  expect((await row.get()).updateTime?.isEqual((await db.doc(path).get()).updateTime!)).toBe(true);
  const deleted = await call(post, {action: "delete", id});
  expect(deleted.status, JSON.stringify(deleted.data)).toBe(200);
  expect(await shadow.readShadowRevision(db)).toBe(epoch + 3);
  expect((await row.get()).exists).toBe(false);
  expect((await db.doc(path).get()).exists).toBe(false);
  const token = randomUUID();
  const lock = db.doc(HISTORICAL_ARCHIVE_LOCK_PATH);
  await lock.set({token, uid: "demo-admin"});
  try {
    const denied = await call(post, {action: "archive-restore", id, data, archiveToken: "wrong"});
    expect(denied.status).toBe(409);
    expect(await shadow.readShadowRevision(db)).toBe(epoch + 3);
    const restored = await call(post, {action: "archive-restore", id, data, archiveToken: token});
    expect(restored.status, JSON.stringify(restored.data)).toBe(200);
    expect((await shadow.lookupShadowReferences(db, first)).paths).toContain(path);
    const updated = await call(post, {action: "archive-update", id, data: {seasonName: "2027-28"}, archiveToken: token});
    expect(updated.status, JSON.stringify(updated.data)).toBe(200);
    expect((await shadow.lookupShadowReferences(db, first)).paths).toContain(path);
    const removed = await call(post, {action: "archive-delete", id, archiveToken: token});
    expect(removed.status, JSON.stringify(removed.data)).toBe(200);
    expect(await shadow.readShadowRevision(db)).toBe(epoch + 6);
    expect((await row.get()).exists).toBe(false);
    expect((await db.doc(path).get()).exists).toBe(false);
  } finally { await lock.delete(); }
}, 180000);


it("I8 roster API: create, release, restore, remove and atomic import", async () => {
  const registry = (await import("@/app/api/admin/season-roster-registry/route")).POST;
  const membership = (await import("@/app/api/admin/roster-membership/route")).POST;
  const tag = randomUUID(), seasonId = `i8_${tag}`, playerId = `player_${tag}`, other = `other_${tag}`, teamId = `team_${tag}`;
  await Promise.all([
    db.doc("admins/demo-admin").set({active: true}),
    db.doc(`seasons/${seasonId}`).set({status: "draft", competitionId: "demo"}),
    db.doc(`seasons/${seasonId}/teamEntries/${teamId}`).set({status: "active", teamId}),
    db.doc(`players/${playerId}`).set({competitionId: "demo"}),
    db.doc(`players/${other}`).set({competitionId: "demo"}),
  ]);
  const epoch = (await shadow.readShadowRevision(db))!;
  const input = {seasonId, playerId, teamId, role: "Portiere"};
  const created = await call(registry, {action: "create", input});
  expect(created.status, JSON.stringify(created.data)).toBe(200);
  const seasonPlayerId = created.data.seasonPlayerId;
  const path = `seasonPlayers/${seasonPlayerId}`;
  const ref = db.doc(path);
  const row = db.collection(shadow.SHADOW_ROWS).doc(shadow.shadowRowId(path));
  const check = async (delta: number) => {
    expect(await shadow.readShadowRevision(db)).toBe(epoch + delta);
    expect((await row.get()).updateTime?.isEqual((await ref.get()).updateTime!)).toBe(true);
    expect((await shadow.lookupShadowReferences(db, playerId)).paths).toContain(path);
  };
  await check(1);
  const release = await call(membership, {action: "release", seasonPlayerId, expectedPlayerId: playerId});
  expect(release.status, JSON.stringify(release.data)).toBe(200);
  await check(2);
  expect((await ref.get()).get("status")).toBe("inactive");
  const restored = await call(membership, {action: "restore", seasonPlayerId, expectedPlayerId: playerId, teamId, role: "Portiere"});
  expect(restored.status, JSON.stringify(restored.data)).toBe(200);
  await check(3);
  expect((await ref.get()).get("leftAt")).toBeUndefined();
  const removed = await call(registry, {action: "remove", seasonPlayerId, expectedPlayerId: playerId});
  expect(removed.status, JSON.stringify(removed.data)).toBe(200);
  expect(await shadow.readShadowRevision(db)).toBe(epoch + 4);
  expect((await row.get()).exists).toBe(false);
  const imported = await call(registry, {action: "createMany", inputs: [input, {...input, playerId: other}]});
  expect(imported.status, JSON.stringify(imported.data)).toBe(200);
  expect(await shadow.readShadowRevision(db)).toBe(epoch + 5);
  const duplicate = await call(registry, {action: "createMany", inputs: [input]});
  expect(duplicate.status).toBe(409);
  expect(await shadow.readShadowRevision(db)).toBe(epoch + 5);
}, 180000);

it("I9 guest registration indexes all committed documents atomically", async () => {
  const post = (await import("@/app/api/admin/season-roster-registry/route")).POST;
  const tag = randomUUID(), seasonId = `i9_${tag}`, teamId = `team_${tag}`, matchId = `match_${tag}`, guestId = `guest_${tag}`;
  const name = `Demo Guest${tag}`;
  const guest = {id: guestId, name, firstName: "Demo", lastName: `Guest${tag}`, birthYear: 1990, role: "Portiere"};
  const side = {teamId, playerIds: [], guestPlayers: [guest], approvedGuestIds: [guestId], goalkeeperId: guestId, goalkeeper: {kind: "guest", guestPlayerId: guestId}};
  const lineupPath = `matchLineups/${matchId}`, requestPath = `lineupRequests/${matchId}__${teamId}`;
  await Promise.all([
    db.doc("admins/demo-admin").set({active: true}),
    db.doc(`seasons/${seasonId}`).set({status: "draft", competitionId: `demo_${tag}`}),
    db.doc(`seasons/${seasonId}/teamEntries/${teamId}`).set({status: "active", teamId}),
    db.doc(`matches/${matchId}`).set({seasonId, homeTeamId: teamId, awayTeamId: "away"}),
    db.doc(lineupPath).set({home: side}),
    db.doc(requestPath).set(side),
  ]);
  const epoch = (await shadow.readShadowRevision(db))!;
  const input = {action: "register_lineup_guest", matchId, seasonId, teamId, side: "home", guestId, expectedGuestName: name};
  const result = await call(post, input);
  expect(result.status, JSON.stringify(result.data)).toBe(200);
  const playerId = result.data.playerId as string;
  expect(playerId).toBeTruthy();
  expect(await shadow.readShadowRevision(db)).toBe(epoch + 1);
  const paths = (await shadow.lookupShadowReferences(db, playerId)).paths;
  for (const path of [lineupPath, requestPath, `players/${playerId}`, `playerPrivateProfiles/${playerId}`]) {
    expect(paths).toContain(path);
    expect((await db.collection(shadow.SHADOW_ROWS).doc(shadow.shadowRowId(path)).get()).updateTime?.isEqual((await db.doc(path).get()).updateTime!)).toBe(true);
  }
  expect((await db.doc(lineupPath).get()).get("home.goalkeeperId")).toBe(playerId);
  expect((await db.doc(lineupPath).get()).get("home.guestPlayers")).toEqual([]);
  expect((await call(post, input)).status).not.toBe(200);
  expect(await shadow.readShadowRevision(db)).toBe(epoch + 1);
}, 180000);


it("I10 report lifecycle: indexed draft cleanup and locked writes leave history untouched", async () => {
  const post = (await import("@/app/api/admin/match-report/route")).POST;
  const tag = randomUUID(), seasonId = `i10_${tag}`, matchId = `match_${tag}`, playerId = `player_${tag}`;
  const identity = {seasonId, homeTeamId: "home", awayTeamId: "away"};
  await db.doc(`seasons/${seasonId}`).set({status: "active"});
  const lock = db.doc("playerMergeLocks/global");
  expect((await lock.get()).exists).toBe(false);
  for (const phase of ["regular", "final"] as const) {
    const matchPath = `${phase === "regular" ? "matches" : "finalStageMatches"}/${matchId}`;
    const reportPath = `${phase === "regular" ? "matchReports" : "finalStageMatchReports"}/${matchId}`;
    const draftPath = `matchReportDrafts/${phase}_${matchId}`;
    const jobPath = `matchPublicationJobs/${phase}_${matchId}`;
    const historyPath = `${reportPath}/versions/1`;
    const row = (path: string) => db.collection(shadow.SHADOW_ROWS).doc(shadow.shadowRowId(path));
    const report = {matchId, status: "played", homeScore: 2, awayScore: 0, homePresentPlayerIds: [playerId], awayPresentPlayerIds: [], performances: {}, goals: [], mvpPlayerId: playerId};
    const body = {phase, matchId, report, expectedMatch: identity};
    await db.doc(matchPath).set({...identity, status: "finished"});
    // Seed a genuinely indexed legacy draft, not just an unindexed document.
    await db.runTransaction(async tx => {
      const context = await shadow.prepareShadowIndex(db, tx);
      shadow.stageShadowIndex(db, tx, context, [{path: draftPath, after: {playerId}}]);
      tx.create(db.doc(draftPath), {playerId});
    });
    expect((await row(draftPath).get()).exists).toBe(true);
    expect((await shadow.lookupShadowReferences(db, playerId)).paths).toContain(draftPath);
    const epoch = (await shadow.readShadowRevision(db))!;
    const draft = await call(post, {...body, action: "draft"});
    expect(draft.status, JSON.stringify(draft.data)).toBe(200);
    const paths = [matchPath, reportPath, draftPath, jobPath, historyPath];
    const snapshot = async () => Promise.all(paths.flatMap(path => [db.doc(path), row(path)]).map(async ref => {
      const snap = await ref.get();
      return {path: ref.path, exists: snap.exists, data: snap.data(), updateTime: snap.updateTime};
    }));
    const lockedDraft = await snapshot();
    await lock.create({token: tag, action: "apply"});
    try {
      for (const input of [{...body, action: "draft"}, {...body, action: "publish", expectedVersion: 1}]) {
        const denied = await call(post, input);
        expect(denied.status).toBe(409);
        expect(denied.data.code).toBe("PLAYER_MERGE_BUSY");
      }
      expect(await snapshot()).toEqual(lockedDraft);
      expect(await shadow.readShadowRevision(db)).toBe(epoch + 1);
    } finally { await lock.delete(); }
    const published = await call(post, {...body, action: "publish", expectedVersion: 1});
    expect(published.status, JSON.stringify(published.data)).toBe(200);
    expect(await shadow.readShadowRevision(db)).toBe(epoch + 2);
    expect((await db.doc(draftPath).get()).exists).toBe(false);
    expect((await row(draftPath).get()).exists).toBe(false);
    const references = (await shadow.lookupShadowReferences(db, playerId)).paths;
    expect(references).not.toContain(draftPath);
    expect(references).toEqual(expect.arrayContaining([reportPath, historyPath]));
    const publishedState = await snapshot();
    await lock.create({token: tag, action: "apply"});
    try {
      const denied = await call(post, {...body, action: "publish", expectedVersion: 1});
      expect(denied.status).toBe(409);
      expect(denied.data.code).toBe("PLAYER_MERGE_BUSY");
      if (phase === "regular") {
        const photo = await call(post, {...body, action: "mvp-photo", expectedVersion: 1, expectedMvpPlayerId: playerId, photoUrl: "https://example.test/i10.jpg"});
        expect(photo.status).toBe(409);
        expect(photo.data.code).toBe("PLAYER_MERGE_BUSY");
      }
      expect(await snapshot()).toEqual(publishedState);
      expect(await shadow.readShadowRevision(db)).toBe(epoch + 2);
    } finally { await lock.delete(); }
  }
}, 180000);


it("I11 lineup admin API: all four operations index exact post-images and respect merge lock", async () => {
  const post = (await import("@/app/api/admin/lineups/route")).POST;
  const tag = randomUUID(), seasonId = `i11_${tag}`, matchId = `match_${tag}`, teamId = `team_${tag}`;
  const playerId = `player_${tag}`, guestId = `guest_${tag}`, otherId = `other_${tag}`;
  const name = "Demo Guest";
  const guest = {id: guestId, name};
  const home = {teamId, playerIds: [playerId], guestPlayers: [guest], approvedGuestIds: [], goalkeeperId: guestId, goalkeeper: {kind: "guest", guestPlayerId: guestId}};
  const lineup = db.doc(`matchLineups/${matchId}`), request = db.doc(`lineupRequests/${matchId}__${teamId}`);
  await Promise.all([
    db.doc("admins/demo-admin").set({active: true}),
    db.doc(`matches/${matchId}`).set({seasonId, homeTeamId: teamId, awayTeamId: "away"}),
    db.doc(`players/${playerId}`).set({}),
    db.doc(`seasonPlayers/i11_${tag}`).set({seasonId, teamId, playerId, status: "active"}),
    lineup.set({matchId, seasonId, home, away: {playerIds: [otherId]}}), request.set(home),
  ]);
  const base = {matchId, seasonId, teamId, side: "home", guestId, expectedGuestName: name};
  const epoch = (await shadow.readShadowRevision(db))!;
  const check = async (delta: number) => {
    expect(await shadow.readShadowRevision(db)).toBe(epoch + delta);
    const audits = await db.collection("lineupAdminEdits").where("matchId", "==", matchId).get();
    expect(audits.size).toBe(delta);
    for (const doc of [(await lineup.get()), (await request.get()), ...audits.docs]) {
      const row = await db.collection(shadow.SHADOW_ROWS).doc(shadow.shadowRowId(doc.ref.path)).get();
      expect(row.updateTime?.isEqual(doc.updateTime!)).toBe(true);
    }
    expect((await shadow.lookupShadowReferences(db, playerId)).paths).toContain(lineup.path);
    expect((await shadow.lookupShadowReferences(db, otherId)).paths).toContain(lineup.path);
  };
  const approve = {...base, action: "approve_guest"};
  const rename = {...base, action: "rename_guest", lastName: "Rossi", firstName: "Mario"};
  const remove = {...base, action: "delete_guest", expectedGuestName: "Rossi Mario"};
  const save = {matchId, seasonId, teamId, side: "home", playerIds: [playerId], expectedPlayerIds: [playerId], goalkeeperId: playerId, expectedGoalkeeperId: null};
  const lock = db.doc("playerMergeLocks/global");
  await lock.set({active: true});
  try {
    for (const input of [approve, rename, remove, save]) expect((await call(post, input)).status).toBe(409);
    expect(await shadow.readShadowRevision(db)).toBe(epoch);
    expect((await lineup.get()).get("home")).toEqual(home);
    expect((await request.get()).data()).toEqual(home);
    expect((await db.collection("lineupAdminEdits").where("matchId", "==", matchId).get()).empty).toBe(true);
  } finally { await lock.delete(); }
  for (const [i, input] of [approve, rename, remove, save].entries()) {
    const result = await call(post, input);
    expect(result.status, JSON.stringify(result.data)).toBe(200);
    await check(i + 1);
    if (i === 0) {
      expect((await call(post, approve)).status).toBe(200);
      await check(1);
    }
    if (i === 2) {
      expect((await lineup.get()).get("home.goalkeeper")).toBeNull();
      expect((await request.get()).get("guestPlayers")).toEqual([]);
      expect((await shadow.lookupShadowReferences(db, guestId)).paths).not.toContain(lineup.path);
    }
  }
  expect((await lineup.get()).get("home.goalkeeperId")).toBe(playerId);
  expect((await request.get()).get("goalkeeperId")).toBe(playerId);
}, 180000);


it("P2C roster routes reject tombstoned profiles without partial writes", async () => {
  const registry = (await import("@/app/api/admin/season-roster-registry/route")).POST;
  const membership = (await import("@/app/api/admin/roster-membership/route")).POST;
  const tag = randomUUID(), seasonId = `p2c_${tag}`, teamId = `team_${tag}`;
  const playerId = `player_${tag}`, other = `other_${tag}`;
  const tombstone = db.doc(`playerMergeTombstones/${playerId}`);
  await Promise.all([
    db.doc("admins/demo-admin").set({active: true}),
    db.doc(`seasons/${seasonId}`).set({status: "draft", competitionId: `demo_${tag}`}),
    db.doc(`seasons/${seasonId}/teamEntries/${teamId}`).set({status: "active", teamId}),
    db.doc(`players/${playerId}`).set({competitionId: `demo_${tag}`}),
    db.doc(`players/${other}`).set({competitionId: `demo_${tag}`}),
    tombstone.set({targetPlayerId: other}),
  ]);
  const input = {seasonId, playerId, teamId, role: "Portiere"};
  const epoch = await shadow.readShadowRevision(db);
  expect((await call(registry, {action: "create", input})).status).toBe(409);
  expect((await call(registry, {action: "createMany", inputs: [{...input, playerId: other}, input]})).status).toBe(409);
  expect((await db.collection("seasonPlayers").where("seasonId", "==", seasonId).get()).empty).toBe(true);
  for (const id of [playerId, other]) expect((await db.doc(`seasonPlayerKeys/${registryKey(seasonId, id)}`).get()).exists).toBe(false);
  expect(await shadow.readShadowRevision(db)).toBe(epoch);
  await tombstone.delete();
  const created = await call(registry, {action: "create", input});
  expect(created.status, JSON.stringify(created.data)).toBe(200);
  const seasonPlayerId = created.data.seasonPlayerId;
  const ref = db.doc(`seasonPlayers/${seasonPlayerId}`);
  const release = {action: "release", seasonPlayerId, expectedPlayerId: playerId};
  const restore = {action: "restore", seasonPlayerId, expectedPlayerId: playerId, teamId, role: "Portiere"};
  await tombstone.set({targetPlayerId: other});
  const before = await ref.get(), revision = await shadow.readShadowRevision(db);
  expect((await call(membership, release)).status).toBe(409);
  expect((await ref.get()).updateTime?.isEqual(before.updateTime!)).toBe(true);
  expect(await shadow.readShadowRevision(db)).toBe(revision);
  await tombstone.delete();
  expect((await call(membership, release)).status).toBe(200);
  await tombstone.set({targetPlayerId: other});
  const inactive = await ref.get(), inactiveRevision = await shadow.readShadowRevision(db);
  expect((await call(membership, restore)).status).toBe(409);
  expect((await ref.get()).updateTime?.isEqual(inactive.updateTime!)).toBe(true);
  expect(await shadow.readShadowRevision(db)).toBe(inactiveRevision);
  await tombstone.delete();
  expect((await call(membership, restore)).status).toBe(200);
}, 180000);

it("P2C guest registration rejects a tombstoned exact identity", async () => {
  const post = (await import("@/app/api/admin/season-roster-registry/route")).POST;
  const tag = randomUUID(), seasonId = `p2cg_${tag}`, teamId = `team_${tag}`, matchId = `match_${tag}`, guestId = `guest_${tag}`, playerId = `player_${tag}`;
  const name = `Demo Guest${tag}`, competitionId = `demo_${tag}`;
  const guest = {id: guestId, name, firstName: "Demo", lastName: `Guest${tag}`, birthYear: 1990, role: "Portiere"};
  const side = {teamId, playerIds: [], guestPlayers: [guest], approvedGuestIds: [guestId], goalkeeperId: guestId, goalkeeper: {kind: "guest", guestPlayerId: guestId}};
  const lineup = db.doc(`matchLineups/${matchId}`), request = db.doc(`lineupRequests/${matchId}__${teamId}`);
  const tombstone = db.doc(`playerMergeTombstones/${playerId}`);
  await Promise.all([
    db.doc("admins/demo-admin").set({active: true}),
    db.doc(`seasons/${seasonId}`).set({status: "draft", competitionId}),
    db.doc(`seasons/${seasonId}/teamEntries/${teamId}`).set({status: "active", teamId}),
    db.doc(`matches/${matchId}`).set({seasonId, homeTeamId: teamId, awayTeamId: "away"}),
    db.doc(`players/${playerId}`).set({competitionId, firstName: guest.firstName, lastName: guest.lastName}),
    db.doc(`playerPrivateProfiles/${playerId}`).set({birthYear: 1990}),
    tombstone.set({targetPlayerId: `other_${tag}`}), lineup.set({home: side}), request.set(side),
  ]);
  const before = await lineup.get(), requestBefore = await request.get(), epoch = await shadow.readShadowRevision(db);
  const input = {action: "register_lineup_guest", matchId, seasonId, teamId, side: "home", guestId, expectedGuestName: name};
  const rejected = await call(post, input);
  expect(rejected.status, JSON.stringify(rejected.data)).toBe(409);
  expect((await lineup.get()).updateTime?.isEqual(before.updateTime!)).toBe(true);
  expect((await request.get()).updateTime?.isEqual(requestBefore.updateTime!)).toBe(true);
  expect((await db.collection("seasonPlayers").where("seasonId", "==", seasonId).get()).empty).toBe(true);
  expect((await db.doc(`seasonPlayerKeys/${registryKey(seasonId, playerId)}`).get()).exists).toBe(false);
  expect(await shadow.readShadowRevision(db)).toBe(epoch);
  await tombstone.delete();
  const valid = await call(post, input);
  expect(valid.status, JSON.stringify(valid.data)).toBe(200);
  expect(valid.data.playerId).toBe(playerId);
}, 180000);


it("P2D lineup save rejects a tombstoned guest goalkeeper atomically", async () => {
  const post = (await import("@/app/api/admin/lineups/route")).POST;
  const tag = randomUUID(), seasonId = `p2d_${tag}`, matchId = `match_${tag}`, teamId = `team_${tag}`;
  const playerId = `player_${tag}`, guestId = `guest_${tag}`;
  const home = {teamId, playerIds: [playerId], guestPlayers: [{id: guestId, name: "Demo Keeper"}], approvedGuestIds: [guestId]};
  const lineup = db.doc(`matchLineups/${matchId}`), request = db.doc(`lineupRequests/${matchId}__${teamId}`);
  const marker = db.doc(`playerMergeTombstones/${guestId}`);
  await Promise.all([
    db.doc("admins/demo-admin").set({active: true}),
    db.doc(`matches/${matchId}`).set({seasonId, homeTeamId: teamId, awayTeamId: "away"}),
    db.doc(`players/${playerId}`).set({}),
    db.doc(`seasonPlayers/p2d_${tag}`).set({seasonId, teamId, playerId, status: "active"}),
    lineup.set({matchId, seasonId, home}), request.set(home), marker.set({targetPlayerId: playerId}),
  ]);
  const body = {matchId, seasonId, teamId, side: "home", playerIds: [playerId], expectedPlayerIds: [playerId], goalkeeperId: guestId, expectedGoalkeeperId: null};
  const epoch = (await shadow.readShadowRevision(db))!;
  expect((await call(post, body)).status).toBe(409);
  expect((await lineup.get()).get("home")).toEqual(home);
  expect((await request.get()).data()).toEqual(home);
  expect((await db.collection("lineupAdminEdits").where("matchId", "==", matchId).get()).empty).toBe(true);
  expect(await shadow.readShadowRevision(db)).toBe(epoch);
  await marker.delete();
  const allowed = await call(post, body);
  expect(allowed.status, JSON.stringify(allowed.data)).toBe(200);
  expect((await lineup.get()).get("home.goalkeeperId")).toBe(guestId);
  expect(await shadow.readShadowRevision(db)).toBe(epoch + 1);
}, 180000);

it("P2D regular and final reports reject tombstoned references in drafts and publication", async () => {
  const post = (await import("@/app/api/admin/match-report/route")).POST;
  const tag = randomUUID(), seasonId = `p2d_${tag}`, matchId = `match_${tag}`, playerId = `player_${tag}`;
  const identity = {seasonId, homeTeamId: "home", awayTeamId: "away"};
  await db.doc(`seasons/${seasonId}`).set({status: "active"});
  await db.doc(`playerMergeTombstones/${playerId}`).set({targetPlayerId: `target_${tag}`});
  const report = {matchId, status: "played", homeScore: 1, awayScore: 0, homePresentPlayerIds: [playerId], awayPresentPlayerIds: [], performances: {}, goals: [], mvpPlayerId: playerId};
  for (const phase of ["regular", "final"] as const) {
    const match = db.doc(`${phase === "regular" ? "matches" : "finalStageMatches"}/${matchId}`);
    const path = `${phase === "regular" ? "matchReports" : "finalStageMatchReports"}/${matchId}`;
    await match.set({...identity, status: "finished"});
    const before = (await match.get()).data();
    const epoch = await shadow.readShadowRevision(db);
    for (const action of ["draft", "publish"]) {
      const denied = await call(post, {phase, matchId, report, expectedMatch: identity, expectedVersion: 1, action});
      expect(denied.status, JSON.stringify(denied.data)).toBe(409);
      expect((await db.doc(path).get()).exists).toBe(false);
      expect((await db.doc(`${path}/versions/1`).get()).exists).toBe(false);
      expect((await db.doc(`matchPublicationJobs/${phase}_${matchId}`).get()).exists).toBe(false);
      expect((await match.get()).data()).toEqual(before);
      expect(await shadow.readShadowRevision(db)).toBe(epoch);
    }
  }
}, 180000);
