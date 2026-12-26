import { assertSeasonPlayerWritesAvailable } from "../player/IndividualDeletionSeasonWriteGuard";
import type { Firestore, Transaction } from "firebase-admin/firestore";
import { isArchivedMatchPlayerId } from "../match/TemporaryMatchPlayer";

const mergeableId = /^[A-Za-z0-9_-]{1,180}$/;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const asRecord = (value: unknown): Record<string, unknown> => record(value) ? value : {};
const asArray = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const optionalString = (value: unknown) => value == null || typeof value === "string";
const keys = (value: Record<string, unknown>, allowed: readonly string[]) => Object.keys(value).every(key => allowed.includes(key));
const stringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every(id => typeof id === "string" && !!id.trim());
const playerSnapshotKeys = ["playerId", "playerName", "teamId", "teamName", "role"] as const;
function snapshotValid(value: unknown): value is Record<string, string> {
  return record(value) && keys(value, playerSnapshotKeys) && playerSnapshotKeys.every(key => typeof value[key] === "string") && !!String(value.playerId).trim();
}
function normalizeLineup(value: unknown): Record<string, unknown> {
  if (!record(value) || !keys(value, ["goalkeeperPlayerId", "defenderPlayerIds", "forwardPlayerIds", "outfieldPlayerIds"]) ||
    !optionalString(value.goalkeeperPlayerId) || !stringArray(value.defenderPlayerIds) || !stringArray(value.forwardPlayerIds) ||
    (value.outfieldPlayerIds != null && !stringArray(value.outfieldPlayerIds))) throw new Error("INVALID_AWARDS");
  return {
    goalkeeperPlayerId: value.goalkeeperPlayerId ?? null,
    defenderPlayerIds: value.defenderPlayerIds,
    forwardPlayerIds: value.forwardPlayerIds,
    outfieldPlayerIds: value.outfieldPlayerIds ?? [...value.defenderPlayerIds, ...value.forwardPlayerIds],
  };
}
const allowedInput = ["reviewedAwardDateRange", "reviewedAwardMatchIds", "seasonId", "matchweek", "suggestedMvpPlayerId", "confirmedMvpPlayerId", "confirmedMvpPlayer", "suggestedLineup", "confirmedLineup", "confirmedTeamOfWeekPlayers", "topFiveConfirmed", "playerOfTheWeekConfirmed", "topFiveImageUrl", "topFiveImageKey", "playerOfTheWeekImageUrl", "playerOfTheWeekImageKey", "ludiWeekPublished", "ludiWeekInstagramPostIds", "status"];
const stringFields = ["suggestedMvpPlayerId", "confirmedMvpPlayerId", "topFiveImageUrl", "topFiveImageKey", "playerOfTheWeekImageUrl", "playerOfTheWeekImageKey"];
export function normalizeMatchweekAwards(input: unknown): Record<string, unknown> {
  if (!record(input) || !keys(input, allowedInput) || typeof input.seasonId !== "string" ||
    !input.seasonId || input.seasonId.trim() !== input.seasonId || input.seasonId.includes("/") ||
    input.seasonId === "." || input.seasonId === ".." || !Number.isSafeInteger(input.matchweek) || Number(input.matchweek) < 1 ||
    Buffer.byteLength(`${input.seasonId}-mw${input.matchweek}`, "utf8") > 1500 ||
    (input.status !== "draft" && input.status !== "published") ||
    !stringFields.every(field => optionalString(input[field])) ||
    (input.reviewedAwardMatchIds != null && (!stringArray(input.reviewedAwardMatchIds) ||
      input.reviewedAwardMatchIds.length > 1500 || new Set(input.reviewedAwardMatchIds).size !== input.reviewedAwardMatchIds.length)) ||
    !["topFiveConfirmed", "playerOfTheWeekConfirmed", "ludiWeekPublished"].every(field => input[field] == null || typeof input[field] === "boolean") ||
    (input.confirmedMvpPlayer != null && !snapshotValid(input.confirmedMvpPlayer)) ||
    !Array.isArray(input.confirmedTeamOfWeekPlayers) || !input.confirmedTeamOfWeekPlayers.every(snapshotValid)) throw new Error("INVALID_AWARDS");
  const instagram = input.ludiWeekInstagramPostIds;
  if (instagram != null && (!record(instagram) || !keys(instagram, ["gotw"]) || !optionalString(instagram.gotw))) throw new Error("INVALID_AWARDS");
  const players = input.confirmedTeamOfWeekPlayers;
  if (input.ludiWeekPublished === true && (input.status !== "published" || input.topFiveConfirmed !== true || input.playerOfTheWeekConfirmed !== true ||
    !input.confirmedMvpPlayerId || asRecord(input.confirmedMvpPlayer).playerId !== input.confirmedMvpPlayerId || players.length !== 5 ||
    !players.some(player => player.playerId === input.confirmedMvpPlayerId) || !input.topFiveImageUrl || !input.playerOfTheWeekImageUrl)) throw new Error("INVALID_PUBLICATION");
  return {
    seasonId: input.seasonId, matchweek: input.matchweek,
    ...Object.fromEntries(stringFields.map(field => [field, input[field] ?? null])),
    confirmedMvpPlayer: input.confirmedMvpPlayer ?? null,
    suggestedLineup: normalizeLineup(input.suggestedLineup),
    confirmedLineup: normalizeLineup(input.confirmedLineup),
    confirmedTeamOfWeekPlayers: players,
    topFiveConfirmed: input.topFiveConfirmed === true,
    playerOfTheWeekConfirmed: input.playerOfTheWeekConfirmed === true,
    ...(input.ludiWeekPublished === true ? { ludiWeekPublished: true,
      ...(asRecord(instagram).gotw ? { ludiWeekInstagramPostIds: instagram } : {}) } : {}),
    status: input.status,
  };
}

// All reference-bearing fields in MatchweekAwardsPublication. Legacy and temporary
// IDs outside the exact merge ID domain cannot have a merge tombstone.
function collectAwardPlayerIds(value: unknown): string[] {
  const data = asRecord(value);
  const ids = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value !== "string") return;
    const id = value.trim();
    if (id) ids.add(id);
  };
  add(data.suggestedMvpPlayerId);
  add(data.confirmedMvpPlayerId);
  add(asRecord(data.goalOfTheWeek).playerId);
  add(asRecord(data.confirmedMvpPlayer).playerId);
  for (const field of ["suggestedLineup", "confirmedLineup"]) {
    const lineup = asRecord(data[field]);
    add(lineup.goalkeeperPlayerId);
    for (const list of ["defenderPlayerIds", "forwardPlayerIds", "outfieldPlayerIds"]) {
      for (const id of asArray(lineup[list])) add(id);
    }
  }
  for (const player of asArray(data.confirmedTeamOfWeekPlayers)) add(asRecord(player).playerId);
  return [...ids].sort();
}
export function collectMatchweekAwardMergeableIds(value: unknown): string[] {
  return collectAwardPlayerIds(value).filter(id => mergeableId.test(id));
}
export async function assertMatchweekAwardReferencesAvailable(db: Firestore, tx: Transaction, value: unknown): Promise<void> {
  const allIds = collectAwardPlayerIds(value);
  if (allIds.some(isArchivedMatchPlayerId)) throw new Error("STALE_AWARDS_PLAYER");
  const ids = allIds.filter(id => mergeableId.test(id));
  if (ids.length > 500) throw new Error("AWARDS_TOO_LARGE");
  if (!ids.length) return;
  const markers = await tx.getAll(...ids.map(id => db.doc(`playerMergeTombstones/${id}`)));
  if (markers.some(marker => marker.exists)) throw new Error("STALE_AWARDS_PLAYER");
}

/** All player slots, including the independent GOTW selection. */
export async function assertSeasonMatchweekAwardReferencesAvailable(
  db: Firestore, tx: Transaction, seasonId: string, value: unknown,
): Promise<void> {
  await assertMatchweekAwardReferencesAvailable(db, tx, value);
  await assertSeasonPlayerWritesAvailable(db, tx, seasonId, collectMatchweekAwardMergeableIds(value));
}
