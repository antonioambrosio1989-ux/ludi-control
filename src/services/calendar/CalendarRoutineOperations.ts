import { getCalendarMatchweek, hasCalendarOverride } from "./CalendarPlacement";
import { validCalendarId, validCalendarWeek } from "./CalendarReorganizationValidation";
import { LUDI_HISTORICAL_BYE_TEAM_ID as BYE } from "./LudiHistoricalByes";
import { isMatchTime } from "../../constants/matchTimes";
import type { Match } from "../../types/Match";

/** C4.2A: only scheduling and one-way publication, never sporting membership or pairings. */
export const MAX_ROUTINE_CHANGES = 100;
export type RoutineScheduleInput = { status: "scheduled" | "postponed"; date: string; time: string; venue: string };
export type CalendarRoutineCommand =
  | ({ kind: "schedule"; seasonId: string; matchId: string; baseline: string } & RoutineScheduleInput)
  | { kind: "publish"; seasonId: string; matchweek: number; baseline: string };
export type CalendarRoutinePatch = { matchId: string; patch: Partial<RoutineScheduleInput> | { published: true } };
export class CalendarRoutineRejected extends Error {}
const reject = (message: string): never => { throw new CalendarRoutineRejected(message); };

export function requiresProtectedCalendar(match: Pick<Match, "id" | "matchweek" | "calendarMatchweek" | "matchType">): boolean {
  return hasCalendarOverride(match) || /^reorg-[a-f0-9]{64}-[1-9]\d*$/.test(match.id);
}
export function isRoutinePending(match: Match): boolean {
  return (!match.matchType || match.matchType === "regularSeason") && String(match.awayTeamId) !== BYE &&
    String(match.homeTeamId) !== BYE && ["scheduled", "postponed"].includes(match.status) && match.homeScore == null && match.awayScore == null;
}
export function routineWeekMatches(matches: readonly Match[], matchweek: number): Match[] {
  return matches.filter(m => getCalendarMatchweek(m) === matchweek && String(m.awayTeamId) !== BYE && String(m.homeTeamId) !== BYE);
}
export function routineBaseline(matches: readonly Match[]): string {
  // Includes organizational and sporting identity, scores and every field edited here.
  const rows = matches.map(m => [m.id, m.seasonId, m.matchType ?? "regularSeason", m.matchweek, m.matchweekId,
    m.calendarMatchweek ?? null, String(m.homeTeamId), String(m.awayTeamId), m.date, m.time, m.venue,
    m.status, m.published, m.homeScore ?? null, m.awayScore ?? null]);
  rows.sort((a, b) => String(a[0]) < String(b[0]) ? -1 : String(a[0]) > String(b[0]) ? 1 : 0);
  return JSON.stringify(["calendar-routine-v1", rows]);
}
function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
function exact(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every(k => Object.prototype.hasOwnProperty.call(value, k));
}
export function parseCalendarRoutineCommand(value: unknown): CalendarRoutineCommand {
  const invalid = () => reject("Richiesta di programmazione/pubblicazione non valida.");
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid();
  const v = value as Record<string, unknown>;
  if (!validCalendarId(v.seasonId) || typeof v.baseline !== "string" || !v.baseline.startsWith('["calendar-routine-v1",') || v.baseline.length > 500_000) return invalid();
  if (v.kind === "publish" && exact(v, ["kind", "seasonId", "matchweek", "baseline"]) && validCalendarWeek(v.matchweek))
    return { kind: "publish", seasonId: v.seasonId, matchweek: v.matchweek, baseline: v.baseline };
  if (v.kind !== "schedule" || !exact(v, ["kind", "seasonId", "matchId", "baseline", "status", "date", "time", "venue"]) ||
      !validCalendarId(v.matchId) || (v.status !== "scheduled" && v.status !== "postponed") ||
      typeof v.date !== "string" || v.date.length > 10 || typeof v.time !== "string" || v.time.length > 5 ||
      typeof v.venue !== "string" || !v.venue.trim() || v.venue.trim().length > 160) return invalid();
  if (v.status === "scheduled" && (!validDate(v.date) || !isMatchTime(v.time))) return reject("Selezionare data e orario validi per programmare la partita.");
  return { kind: "schedule", seasonId: v.seasonId, matchId: v.matchId, baseline: v.baseline,
    status: v.status, date: v.date, time: v.time, venue: v.venue.trim() };
}
export function makeRoutineScheduleCommand(match: Match, input: RoutineScheduleInput): CalendarRoutineCommand {
  return parseCalendarRoutineCommand({ kind: "schedule", seasonId: match.seasonId, matchId: match.id, baseline: routineBaseline([match]), ...input });
}
export function makeRoutinePublicationCommand(seasonId: string, matchweek: number, matches: readonly Match[]): CalendarRoutineCommand {
  return parseCalendarRoutineCommand({ kind: "publish", seasonId, matchweek, baseline: routineBaseline(routineWeekMatches(matches, matchweek)) });
}
/** Planner receives authoritative, strictly validated matches from the transaction. No arbitrary patches are accepted. */
export function planRoutineChanges(matches: readonly Match[], command: CalendarRoutineCommand): CalendarRoutinePatch[] {
  const c = parseCalendarRoutineCommand(command);
  if (matches.some(m => m.seasonId !== c.seasonId) || new Set(matches.map(m => m.id)).size !== matches.length)
    return reject("Calendario non verificabile.");
  if (!matches.some(requiresProtectedCalendar)) return reject("Calendario non riorganizzato: usare il flusso ordinario.");
  const chosen = c.kind === "schedule" ? matches.filter(m => m.id === c.matchId) : routineWeekMatches(matches, c.matchweek);
  if (!chosen.length || routineBaseline(chosen) !== c.baseline) return reject("Calendario cambiato dopo l'apertura: aggiornare e ripetere l'operazione.");
  if (c.kind === "schedule") {
    const m = chosen[0];
    if (!isRoutinePending(m)) return reject("Partita non programmabile: cronologia sportiva protetta.");
    // Postponing never invents or overwrites the original date/time.
    const patch: RoutineScheduleInput = { status: c.status, date: c.status === "postponed" ? m.date : c.date,
      time: c.status === "postponed" ? m.time : c.time, venue: c.venue };
    if (patch.status === m.status && patch.date === m.date && patch.time === m.time && patch.venue === m.venue) return [];
    return [{ matchId: m.id, patch }];
  }
  const changes = chosen.filter(m => !m.published);
  if (changes.length > MAX_ROUTINE_CHANGES) return reject("Troppe partite da pubblicare in una singola transazione.");
  for (const m of changes) {
    if (!isRoutinePending(m)) return reject(`Partita ${m.id} non pubblicabile dal calendario: cronologia sportiva protetta.`);
    if (m.status === "scheduled" && (!validDate(m.date) || !isMatchTime(m.time))) return reject(`Completare data e orario della partita ${m.id}.`);
  }
  // Already published matches (including completed ones) are not rewritten. A postponed match can be published as postponed.
  return changes.map(m => ({ matchId: m.id, patch: { published: true } }));
}

/** Render server errors without exposing long generated fixture IDs in the admin UI. */
export function formatCalendarRoutineError(message: string, matches: readonly Match[], teamName: (id: string) => string | undefined): string {
  const byId = new Map(matches.map(match => [String(match.id), match]));
  return message.replace(/\b(?:reorg-[a-f0-9]{64}-[1-9]\d*|[A-Za-z0-9_-]{20,})\b/g, id => {
    const match = byId.get(id);
    if (!match) return /^reorg-[a-f0-9]{64}-[1-9]\d*$/.test(id) ? "recupero non identificato" : id;
    const home = teamName(String(match.displayInverted ? match.awayTeamId : match.homeTeamId)) || "Squadra non identificata";
    const away = teamName(String(match.displayInverted ? match.homeTeamId : match.awayTeamId)) || "Squadra non identificata";
    return `${home} – ${away}`;
  });
}
