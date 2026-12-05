// Legacy null timestamps are valid in existing imports. Missing timestamps
// require explicit calendar evidence, not an inferred date or a fabricated write.
const knownStatuses = new Set(["active", "inactive", "transferred"]);
function validJoinedDate(value: unknown): boolean {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
export function eligibleFinalStageMembership(
  rows: readonly Record<string, unknown>[],
  target: { seasonId: string; teamId: string; playerId: string; competitionId?: unknown },
): boolean {
  const candidates = rows.filter(row => row.seasonId === target.seasonId && row.playerId === target.playerId);
  // Refuse ambiguous identities instead of selecting whichever record arrives first.
  if (candidates.length !== 1) return false;
  const row = candidates[0];
  if (row.teamId !== target.teamId) return false;
  if (row.competitionId !== undefined && (typeof target.competitionId !== "string" || row.competitionId !== target.competitionId)) return false;
  if (row.status !== undefined && (typeof row.status !== "string" || !knownStatuses.has(row.status))) return false;
  return row.createdAt !== undefined || validJoinedDate(row.joinedAt);
}
