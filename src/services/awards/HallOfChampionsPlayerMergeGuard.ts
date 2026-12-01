import { Timestamp, type Firestore, type Transaction } from "firebase-admin/firestore";
import { isRecord, TIMESTAMP_TAG, validWireKey } from "./HallOfChampionsWire";

const mergeableId = /^[A-Za-z0-9_-]{1,180}$/;
const normalFields = new Set(["seasonId", "seasonName", "competitionId", "competitionName", "championTeamId", "championTeamName", "runnerUpTeamId", "runnerUpTeamName", "championScore", "runnerUpScore", "championPenalties", "runnerUpPenalties", "finalGoals", "finalReport", "winnerPhotoUrl", "winnerPhotoKey", "finalMvpPhotoUrl", "finalMvpPhotoKey", "roster"]);
const archiveUpdateFields = new Set(["seasonName", "winnerPhotoUrl", "winnerPhotoKey", "finalMvpPhotoUrl", "finalMvpPhotoKey"]);
const invalid = (): never => { throw new Error("INVALID_CHAMPIONS"); };

function decode(value: unknown, allowTimestamp: boolean, depth = 0): unknown {
  if (depth > 20) return invalid();
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map(item => decode(item, allowTimestamp, depth + 1));
  if (!isRecord(value)) return invalid();
  if (Object.hasOwn(value, TIMESTAMP_TAG)) {
    const ts = value[TIMESTAMP_TAG];
    if (!allowTimestamp || Object.keys(value).length !== 1 || !Array.isArray(ts) || ts.length !== 2 || !Number.isInteger(ts[0]) || !Number.isInteger(ts[1])) return invalid();
    try { return new Timestamp(ts[0], ts[1]); } catch { return invalid(); }
  }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => {
    if (!validWireKey(key)) return invalid();
    return [key, decode(item, allowTimestamp, depth + 1)];
  }));
}

export function decodeChampionsWrite(raw: unknown, mode: "normal" | "archive-update" | "archive-restore"): Record<string, unknown> {
  const data = decode(raw, mode === "archive-restore");
  if (!isRecord(data) || !Object.keys(data).length) return invalid();
  if (mode === "archive-restore") return data;
  const fields = mode === "normal" ? normalFields : archiveUpdateFields;
  if (Object.keys(data).some(key => !fields.has(key))) return invalid();
  if (mode === "archive-update") {
    if (Object.values(data).some(v => typeof v !== "string" || !v.trim())) return invalid();
    return data;
  }
  for (const [field, length] of [["seasonName", 4], ["competitionName", 2], ["championTeamName", 2], ["runnerUpTeamName", 2]] as const) {
    const value = data[field];
    if (typeof value !== "string" || value.trim().length < length) return invalid();
  }
  for (const field of ["championScore", "runnerUpScore"]) {
    const v = data[field];
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0) return invalid();
  }
  for (const field of ["championPenalties", "runnerUpPenalties"]) {
    const v = data[field];
    if (v !== null && v !== undefined && (typeof v !== "number" || !Number.isInteger(v) || v < 0)) return invalid();
  }
  for (const field of ["seasonId", "competitionId", "championTeamId", "runnerUpTeamId", "winnerPhotoUrl", "winnerPhotoKey", "finalMvpPhotoUrl", "finalMvpPhotoKey"]) {
    const v = data[field];
    if (v !== null && v !== undefined && typeof v !== "string") return invalid();
  }
  if (!Array.isArray(data.roster) || !Array.isArray(data.finalGoals)) return invalid();
  if (data.finalReport !== null && data.finalReport !== undefined) {
    if (!isRecord(data.finalReport) || !Array.isArray(data.finalReport.homePlayers) || !Array.isArray(data.finalReport.awayPlayers)) return invalid();
  }
  return data;
}

// Check explicit playerId fields recursively, including legacy nested data. IDs outside
// the V3 merge domain (e.g. historic or temporary IDs) cannot have a V3 marker.
export function collectChampionsMergeableIds(data: unknown): string[] {
  const ids = new Set<string>();
  const add = (value: unknown) => {
    if (value === undefined || value === null || value === "") return;
    if (typeof value !== "string" && typeof value !== "number") return invalid();
    const id = String(value).trim();
    if (mergeableId.test(id)) ids.add(id);
  };
  function walk(value: unknown, depth: number) {
    if (depth > 20) return invalid();
    if (Array.isArray(value)) { for (const item of value) walk(item, depth + 1); return; }
    if (!isRecord(value)) return;
    for (const [key, item] of Object.entries(value)) {
      if (key === "playerId" || /PlayerId$/.test(key)) add(item);
      else if (key === "playerIds" || /PlayerIds$/.test(key)) {
        if (!Array.isArray(item)) return invalid();
        for (const id of item) add(id);
      } else walk(item, depth + 1);
    }
  }
  walk(data, 0);
  // Refuse malformed known lists rather than silently skipping their contents.
  if (isRecord(data)) {
    const lists = [data.roster];
    if (data.finalReport !== null && data.finalReport !== undefined) {
      if (!isRecord(data.finalReport)) return invalid();
      lists.push(data.finalReport.homePlayers, data.finalReport.awayPlayers);
    }
    for (const list of lists) {
      if (list === null || list === undefined) continue; // pre-existing legacy entries
      if (!Array.isArray(list) || list.some(item => !isRecord(item))) return invalid();
    }
  }
  return [...ids].sort();
}
export async function assertChampionsReferencesAvailable(db: Firestore, tx: Transaction, data: unknown): Promise<void> {
  const ids = collectChampionsMergeableIds(data);
  if (ids.length > 500) throw new Error("CHAMPIONS_TOO_LARGE");
  if (!ids.length) return;
  const markers = await tx.getAll(...ids.map(id => db.doc(`playerMergeTombstones/${id}`)));
  if (markers.some(marker => marker.exists)) throw new Error("STALE_CHAMPIONS_PLAYER");
}
