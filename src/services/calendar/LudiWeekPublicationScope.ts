import { awardMatchesForWeek } from "./CalendarAwardMembership";
import { readLudiWeekDateScope, resolveLudiWeekDateMatches, type LudiWeekDateRange } from "./LudiWeekDateRange";
import { buildCompletedMatchweeks } from "@/src/application/ludi-week/buildCompletedMatchweeks";
import type { Match } from "@/src/types/Match";
import type { MatchweekAwardsPublication } from "@/src/types/MatchweekAwardsPublication";

type ScopeReport = { matchId: string | number; status: string; seasonId?: string; data?: unknown };
export type LudiWeekPublicationScope = { matches: Match[]; ready: boolean; dateRange?: LudiWeekDateRange };

/** A persisted period is authoritative: no date re-selection or partial publication. */
export function resolveLudiWeekPublicationScope(
  matches: readonly Match[], reports: readonly ScopeReport[], publication: MatchweekAwardsPublication,
): LudiWeekPublicationScope {
  try {
    const scope = readLudiWeekDateScope(publication);
    if (scope) {
      const result = resolveLudiWeekDateMatches(matches, reports, publication.seasonId, publication.matchweek, scope.range, scope.matchIds);
      return { matches: result.ready ? result.matches : [], ready: result.ready, dateRange: scope.range };
    }
    const selected = awardMatchesForWeek(matches, publication.matchweek, publication);
    return { matches: selected, ready: buildCompletedMatchweeks({ matches: selected, reports: [...reports] }).includes(publication.matchweek) };
  } catch {
    // Invalid persisted scope must never fall back to the sporting matchweek.
    return { matches: [], ready: false };
  }
}
