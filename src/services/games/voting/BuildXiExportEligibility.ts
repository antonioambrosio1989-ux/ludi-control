type Fixture = { id: string | number; homeTeamId: string | number; awayTeamId: string | number };
type Report = { matchId: string; data: { homePresentPlayerIds?: unknown; awayPresentPlayerIds?: unknown } };
export function buildXiAttendanceKey(teamId:string, playerId:string) { return JSON.stringify([teamId,playerId]); }
export function buildXiAttendance(matches: readonly Fixture[], reports: readonly Report[]) {
  const matchById = new Map(matches.map(match => [String(match.id), match]));
  const appearances = new Map<string, number>();
  const available = new Map<string, number>();
  const seenMatches = new Set<string>();
  for (const report of reports) {
    const matchId = String(report.matchId);
    const match = matchById.get(matchId);
    if (!match || seenMatches.has(matchId)) continue;
    seenMatches.add(matchId);
    for (const [teamId, rawIds] of [
      [String(match.homeTeamId ?? ""), report.data.homePresentPlayerIds],
      [String(match.awayTeamId ?? ""), report.data.awayPresentPlayerIds],
    ] as const) {
      if (!teamId) continue;
      available.set(teamId, (available.get(teamId) ?? 0) + 1);
      const ids = Array.isArray(rawIds) ? rawIds.filter(id=>typeof id==="string" || typeof id==="number").map(id=>String(id).trim()).filter(Boolean) : [];
      for (const playerId of new Set(ids)) {
        const key = buildXiAttendanceKey(teamId, playerId);
        appearances.set(key, (appearances.get(key) ?? 0) + 1);
      }
    }
  }
  return { appearances, available };
}
export function meetsBuildXiAttendance(appearances:number, available:number, threshold=0.6) {
  return Number.isInteger(appearances) && Number.isInteger(available) && appearances>0 &&
    available>0 && appearances<=available && appearances/available>=threshold;
}
