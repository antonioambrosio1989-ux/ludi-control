import { prepareReorganization, validateReorganization, type ReorganizationInput, type ReorganizationMatch } from "../../services/calendar/LudiCalendarReorganization";
import { buildLegacyByeOverlay } from "../../services/calendar/LudiLegacyByes";
import { LUDI_HISTORICAL_BYE_TEAM_ID as BYE } from "../../services/calendar/LudiHistoricalByes";
import {
  calendarValidationBaseline, MAX_VALIDATION_MATCHES, MAX_VALIDATION_TEAMS,
  validCalendarId, validCalendarWeek, validationResult,
  type CalendarValidationCommand, type CalendarValidationResult,
} from "../../services/calendar/CalendarReorganizationValidation";

export type CalendarRow = { id: string; data: Record<string, unknown> };
export type CalendarValidationSnapshot = {
  seasonId: string;
  season: Record<string, unknown> | undefined;
  teamEntries: readonly CalendarRow[];
  withdrawals: readonly CalendarRow[];
  teams: readonly CalendarRow[];
  competition: CalendarRow | undefined;
  matches: readonly CalendarRow[];
};

/** Only known validation problems are returned to the UI; unexpected SDK errors remain internal. */
export class CalendarValidationBlocked extends Error {}
function block(message: string): never { throw new CalendarValidationBlocked(message); }
function id(value: unknown, context: string): string {
  if (!validCalendarId(value)) block(`Identificativo non valido: ${context}.`);
  return value;
}
function assertUnique(ids: readonly string[], label: string) {
  if (new Set(ids).size !== ids.length) block(`${label}: identificativi duplicati.`);
}

/** Shared by the read-only loader to fetch only the registered teams; never trusts the browser. */
export function calendarRegisteredTeamIds(entries: readonly CalendarRow[], withdrawals: readonly CalendarRow[]): string[] {
  if (entries.length > MAX_VALIDATION_TEAMS || withdrawals.length > MAX_VALIDATION_TEAMS) block("Registro squadre oltre il limite di verifica.");
  const entryIds = entries.map(row => id(row.data.teamId ?? row.id, "iscrizione stagionale"));
  const withdrawalIds = withdrawals.map(row => id(row.data.teamId ?? row.id, "ritiro"));
  assertUnique(entryIds, "Iscrizioni"); assertUnique(withdrawalIds, "Ritiri");
  if (withdrawalIds.some(teamId => !entryIds.includes(teamId))) block("Registro ritiri non coerente con le iscrizioni stagionali.");
  return [...new Set([...entryIds, ...withdrawalIds])].sort();
}

function readRegularMatch(row: CalendarRow, seasonId: string): ReorganizationMatch | null {
  const m = row.data;
  if (m.seasonId !== seasonId) block("Partita con stagione discordante.");
  if (m.matchType === "titlePlayoff") return null;
  if (m.matchType !== undefined && m.matchType !== "regularSeason") block(`Tipo partita sconosciuto: ${row.id}.`);
  const matchId = id(row.id, "partita");
  if (!validCalendarWeek(m.matchweek) || (m.calendarMatchweek !== undefined && !validCalendarWeek(m.calendarMatchweek)))
    block(`Matchweek non valida nella partita ${matchId}.`);
  if (m.calendarRecovery !== undefined && (m.calendarRecovery !== true || !validCalendarWeek(m.calendarMatchweek) || !/^reorg-[a-f0-9]{64}-[1-9]\d*$/.test(matchId)))
    block(`Riferimento recupero non valido: ${matchId}.`);
  if (m.matchweekId !== undefined && (typeof m.matchweekId !== "string" || !m.matchweekId.trim()))
    block(`Riferimento sportivo non valido nella partita ${matchId}.`);
  if (typeof m.status !== "string" || !["scheduled", "postponed", "live", "finished", "played", "walkover", "cancelled"].includes(m.status))
    block(`Stato partita non riconosciuto: ${matchId}.`);
  if (m.published !== undefined && typeof m.published !== "boolean") block(`Pubblicazione non valida: ${matchId}.`);
  for (const score of [m.homeScore, m.awayScore]) {
    if (score != null && (typeof score !== "number" || !Number.isSafeInteger(score) || score < 0)) block(`Punteggio non valido: ${matchId}.`);
  }
  if (typeof m.date !== "string" || typeof m.time !== "string") block(`Data o orario non presenti: ${matchId}.`);
  return {
    id: matchId, matchweek: m.matchweek, ...(m.calendarMatchweek === undefined ? {} : { calendarMatchweek: m.calendarMatchweek as number }),
    matchType: "regularSeason", status: m.status, homeTeamId: id(m.homeTeamId, "squadra casa"),
    awayTeamId: id(m.awayTeamId, "squadra trasferta"), date: m.date, time: m.time,
    published: m.published === true, homeScore: typeof m.homeScore === "number" ? m.homeScore : undefined,
    awayScore: typeof m.awayScore === "number" ? m.awayScore : undefined,
  };
}

/** Rebuild the C2 model exclusively from the complete, authoritative season snapshot. */
export function buildAuthoritativeCalendarInput(snapshot: CalendarValidationSnapshot, command: Pick<CalendarValidationCommand, "seasonId" | "targetMatchweek" | "includeIncompleteWeeks"> & Partial<Pick<CalendarValidationCommand, "baseline" | "plan">>): ReorganizationInput {
  const { season, seasonId } = snapshot;
  if (seasonId !== command.seasonId || !season || (season.status !== "draft" && season.status !== "active") || season.regularSeasonClosed === true)
    block("Stagione non disponibile o regular season chiusa.");
  if (season.regularSeasonClosed !== undefined && typeof season.regularSeasonClosed !== "boolean") block("Stato della regular season non valido.");
  if (snapshot.matches.length > MAX_VALIDATION_MATCHES) block("Calendario oltre il limite di verifica.");
  const format = season.format ?? undefined;
  if (format !== undefined && format !== "single_round_robin" && format !== "double_round_robin") block("Formato stagione non riconosciuto.");
  const boundary = season.firstReturnMatchweek;
  if (format === "double_round_robin" && (!validCalendarWeek(boundary) || boundary < 2)) block("Confine tra andata e ritorno non valido.");
  if (format !== "double_round_robin" && boundary != null) block("Confine tra gironi incoerente con il formato stagione.");
  const registeredIds = calendarRegisteredTeamIds(snapshot.teamEntries, snapshot.withdrawals);
  const withdrawn = new Set<string>();
  for (const row of snapshot.withdrawals) {
    const w = row.data;
    if (w.seasonId !== seasonId) block("Registro ritiri con stagione discordante.");
    const teamId = id(w.teamId ?? row.id, "ritiro");
    if (w.state === "active") {
      if (w.effectsApplied !== true) block("Ritiro attivo senza effetti confermati.");
      withdrawn.add(teamId);
    } else if ((typeof w.state !== "string" || !["draft_pending_activation", "draft_cancelled", "cancelled"].includes(w.state)) || w.effectsApplied !== false) {
      block("Stato del registro ritiri non riconosciuto o incoerente.");
    }
  }
  const teamIds: string[] = [];
  for (const row of snapshot.teamEntries) {
    const t = row.data;
    if (t.seasonId !== undefined && t.seasonId !== seasonId) block("Iscrizione con stagione discordante.");
    const teamId = id(t.teamId ?? row.id, "iscrizione stagionale");
    const status = t.status ?? "active";
    if (status === "withdrawn") withdrawn.add(teamId);
    else if (status === "active" && !withdrawn.has(teamId)) teamIds.push(teamId);
    else if (status !== "active" && status !== "completed") block("Stato iscrizione non riconosciuto.");
  }
  if (teamIds.includes(BYE) || registeredIds.includes(BYE)) block("Il riposo non è una squadra iscritta.");
  assertUnique(snapshot.teams.map(t => t.id), "Anagrafiche squadre");
  const teamRows = new Map(snapshot.teams.map(row => [row.id, row.data]));
  for (const teamId of registeredIds) {
    if (!teamRows.has(teamId)) block(`Anagrafica squadra non disponibile: ${teamId}.`);
  }
  const teamInfo = registeredIds.map(teamId => {
    const data = teamRows.get(teamId)!;
    return { id: teamId, name: typeof data.name === "string" ? data.name : "Squadra senza nome",
      aliasName: typeof data.aliasName === "string" ? data.aliasName : undefined };
  });
  assertUnique(snapshot.matches.map(m => m.id), "Partite");
  const regular = snapshot.matches.map(row => readRegularMatch(row, seasonId)).filter((m): m is ReorganizationMatch => m !== null);
  // The known legacy Bristol overlay is reconstructed on the server, never submitted as authority.
  const competitionId = season.competitionId;
  if (competitionId != null && (!validCalendarId(competitionId) || snapshot.competition?.id !== competitionId)) block("Competizione stagione non disponibile.");
  const active = new Set(teamIds);
  const isCurrent = season.isCurrent === true && season.status === "active";
  const overlay = buildLegacyByeOverlay({ seasonId,
    seasonStartYear: isCurrent && typeof season.startYear === "number" ? season.startYear : undefined,
    seasonEndYear: isCurrent && typeof season.endYear === "number" ? season.endYear : undefined,
    competitionName: typeof snapshot.competition?.data.name === "string" ? snapshot.competition.data.name : undefined,
    teams: teamInfo.filter(t => active.has(t.id)), allTeams: teamInfo,
    withdrawnTeamIds: [...withdrawn], matches: regular,
  });
  return {
    teamIds, withdrawnTeamIds: [...withdrawn], matches: [...regular, ...overlay],
    targetMatchweek: command.targetMatchweek, includeIncompleteWeeks: command.includeIncompleteWeeks,
    format: format as ReorganizationInput["format"],
    firstReturnMatchweek: format === "double_round_robin" ? boundary as number : format === "single_round_robin" ? null : undefined,
  };
}

/** Structural validation only. C3C.2/.3 must still verify sporting dependencies and commit freshness. */
export function validateAuthoritativeCalendar(snapshot: CalendarValidationSnapshot, command: CalendarValidationCommand): CalendarValidationResult {
  try {
    const input = buildAuthoritativeCalendarInput(snapshot, command);
    if (calendarValidationBaseline(input) !== command.baseline) {
      return validationResult("stale", ["Il calendario, le squadre o il formato non corrispondono alla bozza aperta. Chiudi e riapri la riorganizzazione."]);
    }
    const issues = validateReorganization(prepareReorganization(input), command.plan);
    const raw = new Map(snapshot.matches.map(row => [row.id, row.data]));
    // Do not mistake a legacy missing published field for an explicit authorization to replace.
    for (const matchId of command.plan.replacedMatchIds) {
      if (raw.get(matchId)?.published !== false) issues.push(`Sostituzione non verificabile: ${matchId} non è esplicitamente non pubblicata.`);
    }
    if (issues.length) return validationResult("invalid", [...new Set(issues)]);
    return { ...validationResult("valid", []), counts: {
      moves: command.plan.moves.length, fixtures: command.plan.fixtures.length,
      replacements: command.plan.replacedMatchIds.length,
      playedMoves: command.plan.moves.filter(move => ["played", "finished", "walkover"].includes(String(raw.get(move.matchId)?.status))).length,
    } };
  } catch (error) {
    if (error instanceof CalendarValidationBlocked) return validationResult("blocked", [error.message]);
    throw error;
  }
}
