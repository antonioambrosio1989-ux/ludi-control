import type { ReorganizationInput, ReorganizationPlan } from "./LudiCalendarReorganization";

/** C3C.1: the only accepted command is a read-only calendar validation. */
export const MAX_VALIDATION_BODY_BYTES = 1024 * 1024;
export const MAX_VALIDATION_MATCHES = 1500;
export const MAX_VALIDATION_TEAMS = 100;
export const MAX_VALIDATION_ITEMS = 1500;
export const validCalendarId = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{1,180}$/.test(value);
export const validCalendarWeek = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 100;

export type CalendarValidationCommand = {
  seasonId: string;
  targetMatchweek: number;
  includeIncompleteWeeks: boolean;
  baseline: string;
  plan: ReorganizationPlan;
};

export type CalendarSportingProjection = {
  version: "sporting-v1";
  protectedThrough: number;
  moves: { matchId: string; sportingMatchweek: number; fromCalendarMatchweek: number; calendarMatchweek: number }[];
  fixtures: { homeTeamId: string; awayTeamId: string; calendarMatchweek: number; sportingMatchweek: number; sportingMatchweekId: string; calendarRecovery?: true }[];
  replacements: string[];
};

export type CalendarValidationResult = {
  status: "valid" | "invalid" | "stale" | "blocked";
  readOnly: true;
  writeEnabled: false;
  /** Separate apply endpoint may be available only on a local demo emulator. */
  applyAvailable?: boolean;
  issues: string[];
  sporting?: CalendarSportingProjection;
  counts?: { moves: number; fixtures: number; replacements: number; playedMoves: number };
};

export const validationResult = (status: CalendarValidationResult["status"], issues: string[]): CalendarValidationResult =>
  ({ status, readOnly: true, writeEnabled: false, issues });

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function exact(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return object(value) && Object.keys(value).length === keys.length && keys.every(key => Object.prototype.hasOwnProperty.call(value, key));
}
function invalidCommand(): never { throw new Error("Richiesta di verifica calendario non valida."); }

/** No client-side season, team, match, status or authorization fields are accepted. */
export function parseCalendarValidationCommand(value: unknown): CalendarValidationCommand {
  if (!exact(value, ["seasonId", "targetMatchweek", "includeIncompleteWeeks", "baseline", "plan"]) ||
      !validCalendarId(value.seasonId) || !validCalendarWeek(value.targetMatchweek) ||
      typeof value.includeIncompleteWeeks !== "boolean" ||
      typeof value.baseline !== "string" || !value.baseline.startsWith('["calendar-v1",') ||
      value.baseline.length > MAX_VALIDATION_BODY_BYTES ||
      !exact(value.plan, ["moves", "fixtures", "replacedMatchIds"])) return invalidCommand();
  const { moves, fixtures, replacedMatchIds } = value.plan;
  if (!Array.isArray(moves) || !Array.isArray(fixtures) || !Array.isArray(replacedMatchIds) ||
      moves.length + fixtures.length + replacedMatchIds.length === 0 ||
      moves.length + fixtures.length + replacedMatchIds.length > MAX_VALIDATION_ITEMS) return invalidCommand();
  const cleanMoves: ReorganizationPlan["moves"] = [];
  const cleanFixtures: ReorganizationPlan["fixtures"] = [];
  const cleanReplacements: string[] = [];
  for (const move of moves) {
    if (!exact(move, ["matchId", "toMatchweek"]) || !validCalendarId(move.matchId) || !validCalendarWeek(move.toMatchweek)) return invalidCommand();
    cleanMoves.push({ matchId: move.matchId, toMatchweek: move.toMatchweek });
  }
  for (const fixture of fixtures) {
    if (!exact(fixture, ["matchweek", "homeTeamId", "awayTeamId"]) || !validCalendarWeek(fixture.matchweek) ||
        !validCalendarId(fixture.homeTeamId) || !validCalendarId(fixture.awayTeamId)) return invalidCommand();
    cleanFixtures.push({ matchweek: fixture.matchweek, homeTeamId: fixture.homeTeamId, awayTeamId: fixture.awayTeamId });
  }
  for (const id of replacedMatchIds) {
    if (!validCalendarId(id)) return invalidCommand();
    cleanReplacements.push(id);
  }
  // Repeated or conflicting IDs are rejected before any Firestore reads.
  const ids = [...cleanMoves.map(move => move.matchId), ...cleanReplacements];
  if (new Set(ids).size !== ids.length) return invalidCommand();
  return {
    seasonId: value.seasonId, targetMatchweek: value.targetMatchweek,
    includeIncompleteWeeks: value.includeIncompleteWeeks, baseline: value.baseline,
    plan: { moves: cleanMoves, fixtures: cleanFixtures, replacedMatchIds: cleanReplacements },
  };
}

/** Canonical comparison of the browser preview and server calendar. This is NOT a save token.
 * Stable across ordering, and includes every field consumed by the C2 structural validator.
 * Unknown/invalid raw Firestore fields must be rejected separately by the server, not defaulted here.
 */
export function calendarValidationBaseline(input: ReorganizationInput): string {
  const matches = input.matches.filter(m => !m.matchType || m.matchType === "regularSeason")
    .map(m => [m.id, m.matchweek, m.calendarMatchweek ?? null, m.status,
      String(m.homeTeamId), String(m.awayTeamId), m.date, m.time, m.published === true,
      m.homeScore ?? null, m.awayScore ?? null]);
  matches.sort((a, b) => String(a[0]) < String(b[0]) ? -1 : String(a[0]) > String(b[0]) ? 1 : 0);
  return JSON.stringify(["calendar-v1", input.targetMatchweek, !!input.includeIncompleteWeeks,
    input.format ?? null, input.firstReturnMatchweek ?? null,
    [...input.teamIds].map(String).sort(), [...input.withdrawnTeamIds].map(String).sort(), matches]);
}
