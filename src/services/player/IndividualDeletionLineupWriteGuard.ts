import type { Firestore, Transaction } from "firebase-admin/firestore";
import { assertSeasonPlayerWritesAvailable } from "./IndividualDeletionSeasonWriteGuard";

const asRecord = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const arr = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const id = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{1,180}$/.test(value);

/** Only live reference slots. Archive snapshots and past audit identities are informational. */
export function collectLineupSeasonReferences(side: unknown): string[] {
  const v = asRecord(side), keeper = asRecord(v.goalkeeper);
  const candidates = [
    ...arr(v.playerIds), ...arr(v.approvedGuestIds), v.goalkeeperId,
    keeper.playerId, keeper.guestPlayerId,
    ...arr(v.guestPlayers).flatMap(g => {
      const guest = asRecord(g);
      return [guest.id, guest.playerId];
    }),
  ];
  return [...new Set(candidates.filter(id))].sort();
}
export async function assertLineupSeasonReferencesAvailable(db: Firestore, tx: Transaction, seasonId: string, side: unknown): Promise<void> {
  await assertSeasonPlayerWritesAvailable(db, tx, seasonId, collectLineupSeasonReferences(side));
}
