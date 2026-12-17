import { getCalendarMatchweek, type CalendarPlacement } from "./CalendarPlacement";

type AwardMatch = CalendarPlacement & { id: string | number; calendarRecovery?: boolean; homeTeamId?: string | number; awayTeamId?: string | number };
type AwardState = {
  status?: unknown;
  topFiveConfirmed?: unknown;
  playerOfTheWeekConfirmed?: unknown;
  ludiWeekPublished?: unknown;
  goalOfTheWeek?: unknown;
  calendarAwardMatchIds?: unknown;
};

export function awardsAssigned(publication?: AwardState | null): boolean {
  return !!publication && (publication.status === "published" ||
    publication.topFiveConfirmed === true || publication.playerOfTheWeekConfirmed === true ||
    publication.ludiWeekPublished === true || !!publication.goalOfTheWeek);
}

/** Do not rewrite sporting IDs or reports. Only create a projection for award consumers. */
export function awardMatchesForWeek<T extends AwardMatch>(
  matches: readonly T[], week: number, publication?: AwardState | null,
): T[] {
  const snapshot = publication?.calendarAwardMatchIds;
  if (snapshot !== undefined && (!Array.isArray(snapshot) ||
      snapshot.some(id => typeof id !== "string") || new Set(snapshot).size !== snapshot.length))
    throw new Error("Riferimenti storici premi non validi.");
  const ids = Array.isArray(snapshot) ? new Set(snapshot) : null;
  return matches.filter(match => (!match.matchType || match.matchType === "regularSeason") && match.homeTeamId !== "__ludi_bye__" && match.awayTeamId !== "__ludi_bye__" &&
    (ids ? ids.has(String(match.id)) : (awardsAssigned(publication) ? (match.calendarRecovery ? -1 : match.matchweek) : getCalendarMatchweek(match)) === week))
    .map(match => ({ ...match, matchweek: week }));
}

export function awardMatchIds(matches: readonly AwardMatch[]): string[] {
  return [...new Set(matches.map(match => String(match.id)))].sort();
}
