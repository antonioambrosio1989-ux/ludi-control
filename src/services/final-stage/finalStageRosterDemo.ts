import { assertSeasonPlayerWritesAvailable } from "../player/IndividualDeletionSeasonWriteGuard";
import { eligibleFinalStageMembership } from "./finalStageRosterEligibility";
import { assertProductionOperationalDb, operationalSeasonIdentityAllowed, productionOperationalApiEnabled, productionPlayerCompetitionMatches, productionSeasonCompetitionId, type OperationalMode } from "../operations/productionOperationalEnvironment";
import { FieldValue, type Firestore, type Transaction } from "firebase-admin/firestore";
import { DEMO_PROJECT } from "../player/playerMergeSafety";
import { finalStageDemoApiEnabled, finalStageLocalUiEnabled } from "./finalStageRosterEnvironment";
import { assertExistingRosterPlayers, assertPlayerMergeUnlocked } from "../player/playerMergeWriteGuard";
import { prepareShadowIndex, stageShadowIndex, stageFinalStageRosterShadowIndex, SHADOW_REVISION_PATH, SHADOW_ROWS } from "../player/playerMergeShadowIndex";

// Legacy demo entry points remain strictly synthetic. The authenticated server
// path supports ordinary data only behind the independent production gate.
type Row = { seasonId: string; teamId: string; playerId: string; role: string; shirtNumber?: number | null };
type ExpectedRow = { id: string; playerId: string; role: string; shirtNumber: number | null };
type Request = { seasonId: string; replaceTeamId?: string; players: Row[]; expectedRoster?: ExpectedRow[] };
const syntheticId = (id: unknown): id is string => typeof id === "string" && /^r44fs-[A-Za-z0-9_-]{1,160}$/.test(id);
const documentId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,180}$/.test(id);
type IdValidator = (id: unknown) => id is string;
const roles = new Set(["Portiere", "Difensore", "Attaccante"]);

function assertDemoEnvironment(db: Firestore) {
  if (Reflect.get(db, "projectId") !== DEMO_PROJECT || !finalStageDemoApiEnabled(process.env))
    throw new Error("SOLO EMULATORI DEMO");
}

function serverMode(db: Firestore): OperationalMode {
  if (productionOperationalApiEnabled(process.env)) {
    assertProductionOperationalDb(db, process.env);
    return "production";
  }
  assertDemoEnvironment(db);
  return "demo";
}

// Production never starts or writes over the demo-only Shadow Index.
async function assertLocalUiShadowAbsent(db: Firestore, tx: Transaction, mode: OperationalMode) {
  if (mode !== "production" && !finalStageLocalUiEnabled(process.env)) return;
  if ((await tx.get(db.doc(SHADOW_REVISION_PATH))).exists || !(await tx.get(db.collection(SHADOW_ROWS).limit(1))).empty)
    throw new Error("FINAL_STAGE_SHADOW_STATE_PRESENT");
}

async function assertProductionRosterCompetition(db: Firestore, tx: Transaction, rawCompetition: unknown, ids: string[]) {
  const competitionId = productionSeasonCompetitionId(rawCompetition);
  if (ids.length === 0) return;
  const profiles = await tx.getAll(...ids.map(id => db.doc(`players/${id}`)));
  if (profiles.some(profile => !profile.exists || !productionPlayerCompetitionMatches(profile.get("competitionId"), competitionId)))
    throw new Error("FINAL_STAGE_PLAYER_COMPETITION_MISMATCH");
}

export async function writeFinalStageRosterDemo(db: Firestore, request: Request) {
  assertDemoEnvironment(db);
  return writeFinalStageRoster(db, request, syntheticId, "demo");
}

export async function writeFinalStageRosterServerCandidate(db: Firestore, request: Request, actorUid: string) {
  if (!documentId(actorUid)) throw new Error("FORBIDDEN");
  return writeFinalStageRoster(db, request, documentId, serverMode(db), actorUid);
}

async function writeFinalStageRoster(db: Firestore, request: Request, validId: IdValidator, mode: OperationalMode, actorUid?: string) {
  const { seasonId, replaceTeamId, players, expectedRoster } = request;
  if (!validId(seasonId) || (replaceTeamId !== undefined && !validId(replaceTeamId)) ||
      !Array.isArray(players) || players.length > 500 || (!players.length && replaceTeamId === undefined))
    throw new Error("FINAL_STAGE_INVALID_REQUEST");
  if (replaceTeamId !== undefined && (mode === "production" || finalStageLocalUiEnabled(process.env)) && expectedRoster === undefined)
    throw new Error("FINAL_STAGE_INVALID_REQUEST");
  if (expectedRoster !== undefined) {
    if (replaceTeamId === undefined || !Array.isArray(expectedRoster) || expectedRoster.length > 500 ||
        expectedRoster.some(row => !row || !documentId(row.id) || !documentId(row.playerId) || !roles.has(row.role) ||
          (row.shirtNumber !== null && (typeof row.shirtNumber !== "number" || !Number.isFinite(row.shirtNumber)))) ||
        new Set(expectedRoster.map(row => row.id)).size !== expectedRoster.length)
      throw new Error("FINAL_STAGE_INVALID_REQUEST");
  }
  const seen = new Set<string>();
  for (const row of players) {
    if (!row || row.seasonId !== seasonId || !validId(row.teamId) || !validId(row.playerId) ||
        (replaceTeamId !== undefined && row.teamId !== replaceTeamId) || !roles.has(row.role) ||
        (row.shirtNumber != null && (!Number.isSafeInteger(row.shirtNumber) || row.shirtNumber < 0)))
      throw new Error("FINAL_STAGE_INVALID_ROW");
    if (seen.has(row.playerId)) throw new Error("FINAL_STAGE_DUPLICATE");
    seen.add(row.playerId);
  }
  const collection = db.collection("finalStagePlayers");
  const newRefs = players.map(() => collection.doc());
  return db.runTransaction(async tx => {
    // Recheck the authenticated actor on each transaction attempt.
    if (actorUid !== undefined && (await tx.get(db.collection("admins").doc(actorUid))).get("active") !== true)
      throw new Error("FORBIDDEN");
    await assertPlayerMergeUnlocked(db, tx);
    await assertLocalUiShadowAbsent(db, tx, mode);
    await assertExistingRosterPlayers(db, tx, [...seen]);
    await assertSeasonPlayerWritesAvailable(db, tx, seasonId, [...seen]);
    const seasonRef = db.doc(`seasons/${seasonId}`);
    const season = await tx.get(seasonRef);
    // Match explicit writable lifecycle states, while retaining stricter demo checks.
    const status = season.get("status");
    if (!season.exists || !operationalSeasonIdentityAllowed(mode, season.get("synthetic")) ||
        (status !== "draft" && status !== "active") ||
        season.get("finalStageClosed") === true)
      throw new Error("FINAL_STAGE_DEMO_SEASON_NOT_WRITABLE");
    if (mode === "production") await assertProductionRosterCompetition(db, tx, season.get("competitionId"), [...seen]);
    const teamIds = [...new Set([...players.map(row => row.teamId), ...(replaceTeamId ? [replaceTeamId] : [])])];
    if (teamIds.length) {
      const teams = await tx.get(seasonRef.collection("teamEntries"));
      for (const id of teamIds) {
        const matches = teams.docs.filter(team => (typeof team.get("teamId") === "string" ? team.get("teamId") : team.id) === id);
        if (matches.length !== 1 || ["withdrawn", "completed"].includes(matches[0].get("status")))
          throw new Error("FINAL_STAGE_TEAM_NOT_REGISTERED");
      }
    }
    const roster = await tx.get(db.collection("seasonPlayers").where("seasonId", "==", seasonId));
    const memberships = roster.docs.map(d => d.data());
    if (players.some(row => !eligibleFinalStageMembership(memberships, { ...row, competitionId: season.get("competitionId") })))
      throw new Error("FINAL_STAGE_INELIGIBLE");
    const existing = await tx.get(collection.where("seasonId", "==", seasonId));
    const removed = existing.docs.filter(d => replaceTeamId !== undefined && d.get("teamId") === replaceTeamId);
    if (expectedRoster !== undefined) {
      const expected = new Map(expectedRoster.map(row => [row.id, row]));
      if (removed.length !== expected.size || removed.some(d => {
        const row = expected.get(d.id);
        const number = d.get("shirtNumber");
        return !row || d.get("playerId") !== row.playerId || d.get("role") !== row.role ||
          (typeof number === "number" && Number.isFinite(number) ? number : null) !== row.shirtNumber;
      })) throw new Error("FINAL_STAGE_STALE_ROSTER");
    }
    const removedIds = new Set(removed.map(d => d.id));
    if (existing.docs.some(d => !removedIds.has(d.id) && seen.has(d.get("playerId"))))
      throw new Error("FINAL_STAGE_DUPLICATE");
    const count = removed.length + players.length;
    if (count > 500) throw new Error("FINAL_STAGE_ATOMIC_LIMIT");
    await assertSeasonPlayerWritesAvailable(db, tx, seasonId, removed.map(d => d.get("playerId")));
    if (!count) return { created: 0, removed: 0 };
    const rows = players.map(row => ({ seasonId, teamId: row.teamId, playerId: row.playerId,
      role: row.role, shirtNumber: row.shirtNumber ?? null,
      createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }));
    const shadow = await prepareShadowIndex(db, tx);
    // Dedicated demo budget: 249 source writes + 249 index writes + revision.
    stageFinalStageRosterShadowIndex(db, tx, shadow, [
      ...removed.map(d => ({ path: d.ref.path, after: null })),
      ...newRefs.map((ref, i) => ({ path: ref.path, after: rows[i] })),
    ]);
    for (const d of removed) tx.delete(d.ref);
    for (let i = 0; i < rows.length; i++) tx.create(newRefs[i], rows[i]);
    return { created: rows.length, removed: removed.length };
  });
}

// Only registration documents are removed, never the player registry or profile.
// Production removal is limited to the exact registration shown to the admin.
type EditRequest = {
  seasonId: string;
  finalStagePlayerId: string;
  expectedPlayerId: string;
} & ({ action: "update"; teamId: string; role: string; shirtNumber?: number | null } |
     { action: "remove" });

export async function editFinalStageRosterDemo(db: Firestore, request: EditRequest) {
  assertDemoEnvironment(db);
  return editFinalStageRoster(db, request, syntheticId, "demo");
}

export async function editFinalStageRosterServerCandidate(db: Firestore, request: EditRequest, actorUid: string) {
  if (!documentId(actorUid)) throw new Error("FORBIDDEN");
  return editFinalStageRoster(db, request, documentId, serverMode(db), actorUid);
}

async function editFinalStageRoster(db: Firestore, request: EditRequest, validId: IdValidator, mode: OperationalMode, actorUid?: string) {
  if (!validId(request.seasonId) || !validId(request.expectedPlayerId) || typeof request.finalStagePlayerId !== "string" ||
      !/^[A-Za-z0-9_-]{1,180}$/.test(request.finalStagePlayerId) ||
      (request.action !== "update" && request.action !== "remove"))
    throw new Error("FINAL_STAGE_INVALID_REQUEST");
  if (request.action === "update" && (!validId(request.teamId) || !roles.has(request.role) ||
      (request.shirtNumber != null && (!Number.isSafeInteger(request.shirtNumber) || request.shirtNumber < 0))))
    throw new Error("FINAL_STAGE_INVALID_ROW");
  const ref = db.collection("finalStagePlayers").doc(request.finalStagePlayerId);
  return db.runTransaction(async tx => {
    // Recheck the authenticated actor on each transaction attempt.
    if (actorUid !== undefined && (await tx.get(db.collection("admins").doc(actorUid))).get("active") !== true)
      throw new Error("FORBIDDEN");
    await assertPlayerMergeUnlocked(db, tx);
    await assertLocalUiShadowAbsent(db, tx, mode);
    const existing = await tx.get(ref);
    const playerId: unknown = existing.get("playerId");
    if (!existing.exists || existing.get("seasonId") !== request.seasonId || !validId(playerId))
      throw new Error("FINAL_STAGE_DEMO_REGISTRATION_NOT_FOUND");
    if (playerId !== request.expectedPlayerId) throw new Error("FINAL_STAGE_STALE_IDENTITY");
    await assertSeasonPlayerWritesAvailable(db, tx, request.seasonId, [playerId]);
    const seasonRef = db.doc(`seasons/${request.seasonId}`);
    const season = await tx.get(seasonRef);
    if (!season.exists || !operationalSeasonIdentityAllowed(mode, season.get("synthetic")) ||
        !["draft", "active"].includes(season.get("status")) ||
        season.get("finalStageClosed") === true)
      throw new Error("FINAL_STAGE_DEMO_SEASON_NOT_WRITABLE");
    if (mode === "production") {
      await assertExistingRosterPlayers(db, tx, [playerId]);
      await assertProductionRosterCompetition(db, tx, season.get("competitionId"), [playerId]);
    }
    if (request.action === "remove") {
      const shadow = await prepareShadowIndex(db, tx);
      stageShadowIndex(db, tx, shadow, [{ path: ref.path, after: null }]);
      tx.delete(ref);
      return { updated: 0, removed: 1 };
    }
    await assertExistingRosterPlayers(db, tx, [playerId]);
    const teams = await tx.get(seasonRef.collection("teamEntries"));
    const matches = teams.docs.filter(team => (typeof team.get("teamId") === "string" ? team.get("teamId") : team.id) === request.teamId);
    if (matches.length !== 1 || ["withdrawn", "completed"].includes(matches[0].get("status")))
      throw new Error("FINAL_STAGE_TEAM_NOT_REGISTERED");
    const roster = await tx.get(db.collection("seasonPlayers").where("seasonId", "==", request.seasonId));
    if (!eligibleFinalStageMembership(roster.docs.map(d => d.data()), {
      seasonId: request.seasonId, teamId: request.teamId, playerId, competitionId: season.get("competitionId"),
    }))
      throw new Error("FINAL_STAGE_INELIGIBLE");
    const registrations = await tx.get(db.collection("finalStagePlayers").where("seasonId", "==", request.seasonId));
    if (registrations.docs.some(d => d.id !== ref.id && d.get("playerId") === playerId))
      throw new Error("FINAL_STAGE_DUPLICATE");
    const update = { teamId: request.teamId, role: request.role, shirtNumber: request.shirtNumber ?? null,
      updatedAt: FieldValue.serverTimestamp() };
    const shadow = await prepareShadowIndex(db, tx);
    stageShadowIndex(db, tx, shadow, [{ path: ref.path, after: { ...existing.data(), ...update } }]);
    tx.update(ref, update);
    return { updated: 1, removed: 0 };
  });
}
