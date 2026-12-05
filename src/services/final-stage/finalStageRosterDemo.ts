import { FieldValue, type Firestore, type Transaction } from "firebase-admin/firestore";
import { DEMO_PROJECT } from "../player/playerMergeSafety";
import { finalStageDemoApiEnabled, finalStageLocalUiEnabled } from "./finalStageRosterEnvironment";
import { assertExistingRosterPlayers, assertPlayerMergeUnlocked } from "../player/playerMergeWriteGuard";
import { prepareShadowIndex, stageShadowIndex, stageFinalStageRosterShadowIndex, SHADOW_REVISION_PATH, SHADOW_ROWS } from "../player/playerMergeShadowIndex";

// Server candidate remains emulator-only. The legacy demo entry points retain
// their synthetic-ID contract; the candidate exercises ordinary ID shapes.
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

// Development UI mode never writes over an initialized Shadow Index. The test
// mode retains its explicit Shadow Index instrumentation and existing coverage.
async function assertLocalUiShadowAbsent(db: Firestore, tx: Transaction) {
  if (!finalStageLocalUiEnabled(process.env)) return;
  if ((await tx.get(db.doc(SHADOW_REVISION_PATH))).exists || !(await tx.get(db.collection(SHADOW_ROWS).limit(1))).empty)
    throw new Error("FINAL_STAGE_SHADOW_STATE_PRESENT");
}

export async function writeFinalStageRosterDemo(db: Firestore, request: Request) {
  return writeFinalStageRoster(db, request, syntheticId);
}

export async function writeFinalStageRosterServerCandidate(db: Firestore, request: Request, actorUid: string) {
  if (!documentId(actorUid)) throw new Error("FORBIDDEN");
  return writeFinalStageRoster(db, request, documentId, actorUid);
}

async function writeFinalStageRoster(db: Firestore, request: Request, validId: IdValidator, actorUid?: string) {
  assertDemoEnvironment(db);
  const { seasonId, replaceTeamId, players, expectedRoster } = request;
  if (!validId(seasonId) || (replaceTeamId !== undefined && !validId(replaceTeamId)) ||
      !Array.isArray(players) || players.length > 500 || (!players.length && replaceTeamId === undefined))
    throw new Error("FINAL_STAGE_INVALID_REQUEST");
  if (replaceTeamId !== undefined && finalStageLocalUiEnabled(process.env) && expectedRoster === undefined)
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
    await assertLocalUiShadowAbsent(db, tx);
    await assertExistingRosterPlayers(db, tx, [...seen]);
    const seasonRef = db.doc(`seasons/${seasonId}`);
    const season = await tx.get(seasonRef);
    // Match explicit writable lifecycle states, while retaining stricter demo checks.
    const status = season.get("status");
    if (!season.exists || season.get("synthetic") !== true ||
        (status !== "draft" && status !== "active") ||
        season.get("finalStageClosed") === true)
      throw new Error("FINAL_STAGE_DEMO_SEASON_NOT_WRITABLE");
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
    const eligible = new Set(roster.docs.filter(d => d.get("status") !== "withdrawn" && d.get("createdAt") !== undefined)
      .map(d => JSON.stringify([d.get("teamId"), d.get("playerId")])));
    if (players.some(row => !eligible.has(JSON.stringify([row.teamId, row.playerId]))))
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
// This entry point remains deliberately unavailable to the live application.
type EditRequest = {
  seasonId: string;
  finalStagePlayerId: string;
  expectedPlayerId: string;
} & ({ action: "update"; teamId: string; role: string; shirtNumber?: number | null } |
     { action: "remove" });

export async function editFinalStageRosterDemo(db: Firestore, request: EditRequest) {
  return editFinalStageRoster(db, request, syntheticId);
}

export async function editFinalStageRosterServerCandidate(db: Firestore, request: EditRequest, actorUid: string) {
  if (!documentId(actorUid)) throw new Error("FORBIDDEN");
  return editFinalStageRoster(db, request, documentId, actorUid);
}

async function editFinalStageRoster(db: Firestore, request: EditRequest, validId: IdValidator, actorUid?: string) {
  assertDemoEnvironment(db);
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
    await assertLocalUiShadowAbsent(db, tx);
    const existing = await tx.get(ref);
    const playerId: unknown = existing.get("playerId");
    if (!existing.exists || existing.get("seasonId") !== request.seasonId || !validId(playerId))
      throw new Error("FINAL_STAGE_DEMO_REGISTRATION_NOT_FOUND");
    if (playerId !== request.expectedPlayerId) throw new Error("FINAL_STAGE_STALE_IDENTITY");
    const seasonRef = db.doc(`seasons/${request.seasonId}`);
    const season = await tx.get(seasonRef);
    if (!season.exists || season.get("synthetic") !== true ||
        !["draft", "active"].includes(season.get("status")) ||
        season.get("finalStageClosed") === true)
      throw new Error("FINAL_STAGE_DEMO_SEASON_NOT_WRITABLE");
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
    if (!roster.docs.some(d => d.get("teamId") === request.teamId && d.get("playerId") === playerId &&
        d.get("status") !== "withdrawn" && d.get("createdAt") !== undefined))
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
