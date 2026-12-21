import { parseCalendarMatchweek } from "@/src/services/calendar/CalendarPlacement";
import type { Match, MatchStatus, MatchType } from "@/src/types/Match";

export function mapMatch(
  documentId: string,
  data: Record<string, unknown>,
): Match {
  const rawStatus = data.status;

  const status: MatchStatus =
    rawStatus === "live" ||
    rawStatus === "finished" ||
    rawStatus === "played" ||
    rawStatus === "postponed" ||
    rawStatus === "cancelled" ||
    rawStatus === "walkover"
      ? rawStatus
      : "scheduled";

  const matchType:
  MatchType =
    data.matchType ===
    "titlePlayoff"
      ? "titlePlayoff"
      : "regularSeason";

  const matchweek =
    typeof data.matchweek === "number"
      ? data.matchweek
      : 1;

  const calendarMatchweek = matchType === "regularSeason"
    ? parseCalendarMatchweek(data.calendarMatchweek) : undefined;

  return {
    id: documentId,

    seasonId:
      typeof data.seasonId === "string"
        ? data.seasonId
        : "",

    matchType,
    ...(matchType === "regularSeason" && data.displayInverted === true ? { displayInverted: true } : {}),

    matchweek,
    ...(calendarMatchweek === undefined ? {} : { calendarMatchweek }),
    ...(matchType === "regularSeason" && data.calendarRecovery === true ? { calendarRecovery: true as const } : {}),

    matchweekId:
      typeof data.matchweekId === "string"
        ? data.matchweekId
        : `mw${matchweek}`,

    date:
      typeof data.date === "string"
        ? data.date
        : "",

    originalScheduledDate:
      typeof data.originalScheduledDate === "string" ? data.originalScheduledDate : undefined,

    time:
      typeof data.time === "string"
        ? data.time
        : "",

    venue:
      typeof data.venue === "string"
        ? data.venue
        : "Centro Sportivo Ludi",

    homeTeamId:
      typeof data.homeTeamId === "string"
        ? data.homeTeamId
        : "",

    awayTeamId:
      typeof data.awayTeamId === "string"
        ? data.awayTeamId
        : "",

    status,

    published:
      typeof data.published === "boolean"
        ? data.published
        : false,

    homeScore:
      typeof data.homeScore === "number"
        ? data.homeScore
        : undefined,

    awayScore:
      typeof data.awayScore === "number"
        ? data.awayScore
        : undefined,

    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
  };
}
