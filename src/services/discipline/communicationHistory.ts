// R4.7C: regular matchweeks and Final Stage match IDs are separate evidence.
// A regular match ID may describe the same service as a regular matchweek.
export function hasCompleteServingHistory(
  servedMatches: number, servedMatchIds: readonly string[],
  servedMatchweeks: readonly number[], finalStageMatchIds: ReadonlySet<string>,
): boolean {
  if (!Number.isSafeInteger(servedMatches) || servedMatches < 0 ||
      new Set(servedMatchIds).size !== servedMatchIds.length ||
      new Set(servedMatchweeks).size !== servedMatchweeks.length) return false;
  const finalCount = servedMatchIds.filter(id => finalStageMatchIds.has(id)).length;
  const regularIds = servedMatchIds.length - finalCount;
  // If both regular histories are present, incomplete or ambiguous overlap is
  // not reconstructed automatically. Only their overlapping count is accepted.
  if (regularIds > 0 && servedMatchweeks.length > 0 && regularIds !== servedMatchweeks.length) return false;
  return servedMatches === finalCount + Math.max(regularIds, servedMatchweeks.length);
}
