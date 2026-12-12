/** Evidence from published match reports, not the official sporting totals. */
const obj = (v: unknown): Record<string, unknown> => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
export function summarizeIdentityReports(playerId: string, reports: readonly {id: string; data: unknown}[]) {
  const seen = new Set<string>();
  let appearances = 0, goals = 0;
  for (const report of reports) {
    const row = obj(report.data), data = obj(row.data);
    if (row.status !== "published" || data.status === "walkover" || seen.has(report.id)) continue;
    seen.add(report.id);
    const present = [data.homePresentPlayerIds, data.awayPresentPlayerIds].some(ids => Array.isArray(ids) && ids.includes(playerId));
    const scored = Array.isArray(data.goals) ? data.goals.map(obj).filter(goal => goal.scorerPlayerId === playerId && goal.type !== "ownGoal").length : 0;
    const performance = Object.values(obj(data.performances)).some(raw => obj(raw).playerId === playerId && ["rated", "sv"].includes(String(obj(raw).status)));
    if (present || performance || scored > 0) appearances++;
    goals += scored;
  }
  return {appearances, goals};
}
