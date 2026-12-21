/** Award-only scope. Never change a fixture's stored sporting or calendar membership. */
export type LudiWeekDateRange = Readonly<{ from: string; to: string }>;

type Fixture = {
  id: string | number;
  seasonId: string;
  matchweek: number;
  date: string;
  status: string;
  published: boolean;
  matchType?: string;
  homeTeamId: string | number;
  awayTeamId: string | number;
};

type ScopePublication = {
  calendarAwardDateRange?: unknown;
  calendarAwardMatchIds?: unknown;
  status?: unknown;
  topFiveConfirmed?: unknown;
  playerOfTheWeekConfirmed?: unknown;
  ludiWeekPublished?: unknown;
  goalOfTheWeek?: unknown;
};

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
const id = (value: unknown): string =>
  typeof value === "string" || (typeof value === "number" && Number.isSafeInteger(value))
    ? String(value) : "";
const validId = (value: string): boolean => value.length > 0 && value.trim() === value && !value.includes("/");
const sortedIds = (ids: Iterable<string>): string[] => [...new Set(ids)].sort();

export function isLudiWeekDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.length !== 10) return false;
  const [year, month, day] = value.split("-").map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return year > 0 && month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1];
}

/** Compare civil dates, not UTC timestamps. Both endpoints are included. */
export function parseLudiWeekDateRange(value: unknown): LudiWeekDateRange {
  const row = record(value);
  if (Object.keys(row).length !== 2 || !isLudiWeekDate(row.from) ||
      !isLudiWeekDate(row.to) || row.from > row.to) {
    throw new Error("INVALID_LUDI_WEEK_DATE_RANGE");
  }
  return { from: row.from, to: row.to };
}

export function sameLudiWeekDateRange(a: LudiWeekDateRange, b: LudiWeekDateRange): boolean {
  return a.from === b.from && a.to === b.to;
}

/** Require a nonempty, unique snapshot for a persisted extraordinary scope. */
export function readLudiWeekDateScope(publication?: ScopePublication | null):
  { range: LudiWeekDateRange; matchIds: string[] } | null {
  if (publication?.calendarAwardDateRange === undefined) return null;
  const range = parseLudiWeekDateRange(publication.calendarAwardDateRange);
  const ids = publication.calendarAwardMatchIds;
  if (!Array.isArray(ids) || !ids.length ||
      ids.some(value => typeof value !== "string" || !validId(value)) ||
      new Set(ids).size !== ids.length) {
    throw new Error("INVALID_LUDI_WEEK_DATE_SNAPSHOT");
  }
  return { range, matchIds: sortedIds(ids) };
}

/** Do not silently reinterpret old publications or switch an already frozen scope. */
export function validateLudiWeekDateScopeRequest(
  publication: ScopePublication | null | undefined, requested: unknown,
): LudiWeekDateRange | null {
  const frozen = readLudiWeekDateScope(publication);
  const range = requested === undefined || requested === null ? null : parseLudiWeekDateRange(requested);
  if (frozen) {
    if (!range || !sameLudiWeekDateRange(frozen.range, range)) throw new Error("LUDI_WEEK_SCOPE_LOCKED");
    return range;
  }
  const hasAwards = publication && (publication.status === "published" ||
    publication.topFiveConfirmed === true || publication.playerOfTheWeekConfirmed === true ||
    publication.ludiWeekPublished === true || !!publication.goalOfTheWeek ||
    publication.calendarAwardMatchIds !== undefined);
  if (range && hasAwards) throw new Error("LUDI_WEEK_SCOPE_LOCKED");
  return range;
}

/**
 * Select actual played games, independent of original matchweek/calendarMatchweek.
 * Published reports are mandatory; a played fixture with a missing report is exposed
 * as pending, never silently treated as a complete awards pool.
 * Pass authoritative (withdrawal-filtered) season fixtures and their raw reports.
 */
export function selectLudiWeekDateMatches<T extends Fixture>(
  fixtures: readonly T[], reports: readonly unknown[], seasonId: string, week: number,
  inputRange: LudiWeekDateRange,
) {
  const range = parseLudiWeekDateRange(inputRange);
  if (!seasonId || !Number.isSafeInteger(week) || week < 1) throw new Error("INVALID_LUDI_WEEK_TARGET");

  const reportIndex = new Map<string, Record<string, unknown>[]>();
  for (const raw of reports) {
    const report = record(raw);
    if (report.seasonId !== undefined && report.seasonId !== seasonId) continue;
    const key = id(report.matchId);
    if (!validId(key)) continue;
    const rows = reportIndex.get(key) ?? [];
    rows.push(report);
    reportIndex.set(key, rows);
  }
  const matches: T[] = [];
  const pending = new Set<string>();
  const invalid = new Set<string>();
  const seen = new Set<string>();
  const duplicated = new Set<string>();
  for (const match of fixtures) {
    if (match.seasonId !== seasonId) continue;
    const key = id(match.id);
    if (seen.has(key)) duplicated.add(key);
    seen.add(key);
  }

  for (const match of fixtures) {
    if (match.seasonId !== seasonId || match.status !== "played" ||
        (match.matchType !== undefined && match.matchType !== "regularSeason")) continue;
    const key = id(match.id);
    const home = id(match.homeTeamId), away = id(match.awayTeamId);
    if (home === "__ludi_bye__" || away === "__ludi_bye__") continue;
    if (!isLudiWeekDate(match.date)) {
      invalid.add(key);
      continue;
    }
    if (match.date < range.from || match.date > range.to) continue;
    if (!validId(key) || !validId(home) || !validId(away) || home === away || duplicated.has(key)) {
      invalid.add(key);
      continue;
    }
    const rows = reportIndex.get(key) ?? [];
    if (rows.length > 1) {
      invalid.add(key);
      continue;
    }
    const report = rows[0], data = record(report?.data);
    if (!match.published || report?.status !== "published" ||
        id(data.matchId) !== key || ["walkover", "cancelled", "postponed", "scheduled", "live"].includes(String(data.status))) {
      pending.add(key);
      continue;
    }
    // Project matchweek only for existing awards aggregators.
    matches.push({ ...match, matchweek: week });
  }
  matches.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 :
    String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0);
  return {
    range,
    matches,
    matchIds: sortedIds(matches.map(match => String(match.id))),
    pendingMatchIds: sortedIds(pending),
    invalidMatchIds: sortedIds(invalid),
    ready: matches.length > 0 && !pending.size && !invalid.size,
  };
}

/** After confirmation use only the saved IDs, not the current fixture dates.
 * Re-check that the referenced reports remain available; never add a new game. */
export function resolveLudiWeekDateMatches<T extends Fixture>(
  fixtures: readonly T[], reports: readonly unknown[], seasonId: string, week: number,
  range: LudiWeekDateRange, frozenIds?: readonly string[],
) {
  if (!frozenIds) return selectLudiWeekDateMatches(fixtures, reports, seasonId, week, range);
  const selected = new Set(frozenIds);
  const original = fixtures.filter(match => selected.has(String(match.id)) && match.seasonId === seasonId);
  const result = selectLudiWeekDateMatches(
    original.map(match => ({ ...match, date: range.from })), reports, seasonId, week, range,
  );
  const invalid = sortedIds([...result.invalidMatchIds, ...frozenIds.filter(key =>
    !result.matchIds.includes(key) && !result.pendingMatchIds.includes(key))]);
  const byId = new Map(original.map(match => [String(match.id), match]));
  return {
    ...result,
    matches: result.matches.map(match => ({ ...match, date: byId.get(String(match.id))!.date })),
    invalidMatchIds: invalid,
    ready: result.ready && !invalid.length && result.matchIds.length === frozenIds.length,
  };
}
