import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { canApplyMergeInDemo, DEMO_PROJECT } from "../player/playerMergeSafety";
import { assertExistingRosterPlayers, assertPlayerMergeUnlocked } from "../player/playerMergeWriteGuard";
import { prepareShadowIndex, stageShadowIndex } from "../player/playerMergeShadowIndex";

// Prototype only: no route or client integration. The production season guard
// must be ported and verified before enabling a real server writer.
type Row = { seasonId: string; teamId: string; playerId: string; role: string; shirtNumber?: number | null };
type Request = { seasonId: string; replaceTeamId?: string; players: Row[] };
const syntheticId = (id: unknown): id is string => typeof id === "string" && /^r44fs-[A-Za-z0-9_-]{1,160}$/.test(id);
const roles = new Set(["Portiere", "Difensore", "Attaccante"]);

export async function writeFinalStageRosterDemo(db: Firestore, request: Request) {
  if (Reflect.get(db, "projectId") !== DEMO_PROJECT || process.env.GCLOUD_PROJECT !== DEMO_PROJECT ||
      !canApplyMergeInDemo(process.env, DEMO_PROJECT) ||
      !/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST || ""))
    throw new Error("SOLO EMULATORI DEMO");
  const { seasonId, replaceTeamId, players } = request;
  if (!syntheticId(seasonId) || (replaceTeamId !== undefined && !syntheticId(replaceTeamId)) ||
      !Array.isArray(players) || players.length > 500 || (!players.length && replaceTeamId === undefined))
    throw new Error("FINAL_STAGE_INVALID_REQUEST");
  const seen = new Set<string>();
  for (const row of players) {
    if (!row || row.seasonId !== seasonId || !syntheticId(row.teamId) || !syntheticId(row.playerId) ||
        (replaceTeamId !== undefined && row.teamId !== replaceTeamId) || !roles.has(row.role) ||
        (row.shirtNumber != null && (!Number.isSafeInteger(row.shirtNumber) || row.shirtNumber < 0)))
      throw new Error("FINAL_STAGE_INVALID_ROW");
    if (seen.has(row.playerId)) throw new Error("FINAL_STAGE_DUPLICATE");
    seen.add(row.playerId);
  }
  const collection = db.collection("finalStagePlayers");
  const newRefs = players.map(() => collection.doc());
  return db.runTransaction(async tx => {
    await assertPlayerMergeUnlocked(db, tx);
    await assertExistingRosterPlayers(db, tx, [...seen]);
    const seasonRef = db.doc(`seasons/${seasonId}`);
    const season = await tx.get(seasonRef);
    // Match explicit writable lifecycle states, while retaining stricter demo checks.
    const status = season.get("status");
    if (!season.exists || season.get("synthetic") !== true ||
        (status !== "draft" && status !== "active") ||
        season.get("regularSeasonClosed") === true || season.get("finalStageClosed") === true)
      throw new Error("FINAL_STAGE_DEMO_SEASON_NOT_WRITABLE");
    const teamIds = [...new Set([...players.map(row => row.teamId), ...(replaceTeamId ? [replaceTeamId] : [])])];
    const teams = teamIds.length ? await tx.getAll(...teamIds.map(id => seasonRef.collection("teamEntries").doc(id))) : [];
    if (teams.some((team, i) => !team.exists || team.get("teamId") !== teamIds[i] ||
        ["withdrawn", "completed"].includes(team.get("status")))) throw new Error("FINAL_STAGE_TEAM_NOT_REGISTERED");
    const roster = await tx.get(db.collection("seasonPlayers").where("seasonId", "==", seasonId));
    const eligible = new Set(roster.docs.filter(d => d.get("status") !== "withdrawn" && d.get("createdAt") != null)
      .map(d => JSON.stringify([d.get("teamId"), d.get("playerId")])));
    if (players.some(row => !eligible.has(JSON.stringify([row.teamId, row.playerId]))))
      throw new Error("FINAL_STAGE_INELIGIBLE");
    const existing = await tx.get(collection.where("seasonId", "==", seasonId));
    const removed = existing.docs.filter(d => replaceTeamId !== undefined && d.get("teamId") === replaceTeamId);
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
    // Existing shadow helper has a tighter limit (150 changes); failure is atomic.
    stageShadowIndex(db, tx, shadow, [
      ...removed.map(d => ({ path: d.ref.path, after: null })),
      ...newRefs.map((ref, i) => ({ path: ref.path, after: rows[i] })),
    ]);
    for (const d of removed) tx.delete(d.ref);
    for (let i = 0; i < rows.length; i++) tx.create(newRefs[i], rows[i]);
    return { created: rows.length, removed: removed.length };
  });
}
