import { belongsToGameWindow, weeklyGameWindow } from "../WeeklyGameSession";

// Selezione deterministica di tutte le partite pubblicate nella settimana di riferimento.
// Le giornate numeriche dei diversi campionati possono essere sfalsate.
export type WeeklyFixture = {
  id: string;
  seasonId: string;
  date: string;
  time: string;
  published: boolean;
  status: string;
  homeTeamId: string;
  awayTeamId: string;
};

export function selectAllWeeklyFixtures<T extends WeeklyFixture>({
  matches,
  activeSeasonIds,
  anchorMatches,
  referenceDate,
}: {
  matches: readonly T[];
  activeSeasonIds: readonly string[];
  anchorMatches: readonly T[];
  referenceDate?: string;
}): T[] {
  const reference = referenceDate ?? anchorMatches.map((match) => match.date).sort()[0];
  if (!reference) return [];
  const window = weeklyGameWindow(reference);
  if (!window) return [];
  const active = new Set(activeSeasonIds);
  const unique = new Map<string, T>();
  for (const match of matches) {
    if (!active.has(match.seasonId) || !match.published || ["cancelled", "postponed"].includes(match.status) ||
      match.homeTeamId === "__ludi_bye__" || match.awayTeamId === "__ludi_bye__" ||
      !belongsToGameWindow(match.date, window)) continue;
    unique.set(match.id, match);
  }
  return [...unique.values()].sort((a, b) =>
    `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`) || a.id.localeCompare(b.id));
}
