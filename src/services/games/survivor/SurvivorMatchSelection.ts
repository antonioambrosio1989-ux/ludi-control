// Selezione esplicita dell'incontro: una squadra può giocare più volte.
export type SurvivorSelectableMatch = { id: string; homeTeamId: string; awayTeamId: string };
export function resolveSurvivorSelectedMatch<T extends SurvivorSelectableMatch>(
  matches: readonly T[], teamId: string, matchId?: string,
): T {
  const candidates = matches.filter(m => m.homeTeamId === teamId || m.awayTeamId === teamId);
  if (matchId) {
    const selected = candidates.find(m => m.id === matchId);
    if (!selected) throw new Error("TEAM_NOT_IN_MATCHWEEK");
    return selected;
  }
  if (candidates.length > 1) throw new Error("MATCH_SELECTION_REQUIRED");
  if (!candidates.length) throw new Error("TEAM_NOT_IN_MATCHWEEK");
  return candidates[0];
}
