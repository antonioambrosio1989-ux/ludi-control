import { assertSeasonPlayerWritesAvailable } from "../player/IndividualDeletionSeasonWriteGuard";
import type { Firestore, Transaction } from "firebase-admin/firestore";
import { isArchivedMatchPlayerId } from "./TemporaryMatchPlayer";

// Same ID domain as the V3 merge route. Temporary IDs (containing '|')
// cannot be merge tombstones. Historical non-mergeable IDs remain supported.
const mergeableId = /^[A-Za-z0-9_-]{1,180}$/;

const asRecord = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const asArray = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

export function collectMatchReportMergeableIds(data: unknown): string[] {
  const report = asRecord(data);
  const ids = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value !== "string" && typeof value !== "number") return;
    const id = String(value).trim();
    if (mergeableId.test(id)) ids.add(id);
  };
  for (const id of asArray(report.homePresentPlayerIds)) add(id);
  for (const id of asArray(report.awayPresentPlayerIds)) add(id);
  for (const [key, performance] of Object.entries(asRecord(report.performances))) {
    add(key);
    add(asRecord(performance).playerId);
  }
  for (const goal of asArray(report.goals)) {
    add(asRecord(goal).scorerPlayerId);
    add(asRecord(goal).assistPlayerId);
  }
  add(report.mvpPlayerId);
  return [...ids].sort();
}

// This read must be performed in the transaction that writes the report.
// A missing marker is read as well, so creation during the operation conflicts.
export async function assertMatchReportReferencesAvailable(
  db: Firestore,
  tx: Transaction,
  report: unknown,
): Promise<void> {
  // Archived guests remain valid for attendance, goals and assists, never for MVP.
  const mvp = asRecord(report).mvpPlayerId;
  if (typeof mvp === "string" && isArchivedMatchPlayerId(mvp.trim())) throw new Error("STALE_REPORT_PLAYER");
  const ids = collectMatchReportMergeableIds(report);
  if (!ids.length) return;
  if (ids.length > 500) throw new Error("REPORT_TOO_LARGE");
  const markers = await tx.getAll(...ids.map(id => db.doc(`playerMergeTombstones/${id}`)));
  if (markers.some(marker => marker.exists)) {
    throw new Error("STALE_REPORT_PLAYER");
  }
}

/** Server mutation entry point: both global and season-scoped markers. */
export async function assertSeasonMatchReportReferencesAvailable(
  db: Firestore, tx: Transaction, seasonId: string, report: unknown,
): Promise<void> {
  await assertMatchReportReferencesAvailable(db, tx, report);
  await assertSeasonPlayerWritesAvailable(db, tx, seasonId, collectMatchReportMergeableIds(report));
}
