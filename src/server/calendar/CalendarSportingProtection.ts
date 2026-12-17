import { projectCalendarRecovery } from "../../services/calendar/CalendarRecoveryProjection";
import { LUDI_HISTORICAL_BYE_TEAM_ID as BYE } from "../../services/calendar/LudiHistoricalByes";
import { validCalendarId, validCalendarWeek, validationResult, type CalendarValidationCommand, type CalendarValidationResult, type CalendarSportingProjection } from "../../services/calendar/CalendarReorganizationValidation";
import { gameWeekDate, gameRoundKey } from "../../services/games/WeeklyGameSession";
import { buildAuthoritativeCalendarInput, CalendarValidationBlocked, validateAuthoritativeCalendar, type CalendarRow, type CalendarValidationSnapshot } from "./CalendarReorganizationValidator";

/** C3C.2: no writes. This is a conservative projection, not permission to commit. */
export const SPORTING_COLLECTIONS = ["matchReports", "disciplinaryRecords", "disciplinarySuspensions", "officialCommunications", "matchweekAwards", "officialMatchweekClosures", "gamesSurvivorEntries", "withdrawalEffectLedgers", "withdrawalWalkoverAwards", "withdrawalReviewSnapshots", "withdrawalActivationIntents"] as const;
export type SportingCollection = typeof SPORTING_COLLECTIONS[number];
export type CalendarSportingEvidence = {
  version: "sporting-v1";
  activeOperations: readonly string[];
  rows: Readonly<Record<SportingCollection, readonly CalendarRow[]>>;
  predictionRounds: readonly CalendarRow[];
  replacementReferences: Readonly<Record<string, readonly string[]>>;
};
export type ProtectedCalendarSnapshot = CalendarValidationSnapshot & { sporting?: CalendarSportingEvidence };
const block = (message: string): never => { throw new CalendarValidationBlocked(message); };
/** A proven candidate-specific conflict is different from missing evidence or a search budget. */
export class CalendarSportingCandidateRejected extends CalendarValidationBlocked {}
export class CalendarSportingSearchLimited extends CalendarValidationBlocked {}
const rejectCandidate = (message: string): never => { throw new CalendarSportingCandidateRejected(message); };
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const MAX_ASSIGNMENT_NODES = 30_000;
const MAX_NEW_FIXTURES = 100;
const knownUnplayedFields = new Set(["seasonId", "matchType", "matchweek", "matchweekId", "calendarMatchweek", "homeTeamId", "awayTeamId", "date", "time", "venue", "status", "published", "homeScore", "awayScore", "createdAt", "updatedAt"]);

/** Any stored reference in the known publication/disciplinary/withdrawal documents blocks replacement. */
export function containsId(value: unknown, matchId: string, depth = 0): boolean {
  if (depth > 32) block("Riferimento storico troppo complesso: revisione necessaria.");
  if (value === matchId) return true;
  if (Array.isArray(value)) return value.some(item => containsId(item, matchId, depth + 1));
  if (!isRecord(value) || Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return false;
  return Object.entries(value).some(([key, item]) => key === matchId || containsId(item, matchId, depth + 1));
}
function rowRef(row: CalendarRow, matchId: string) {
  return row.id === matchId || containsId(row.data, matchId);
}

/** Evidence and calendar must be read in the very same transaction; an absent or incomplete set fails closed. */
export function projectSportingCalendar(snapshot: ProtectedCalendarSnapshot, command: CalendarValidationCommand): CalendarSportingProjection {
  const e = snapshot.sporting;
  if (!e || e.version !== "sporting-v1" || !Array.isArray(e.activeOperations) || !Array.isArray(e.predictionRounds) ||
      !e.rows || SPORTING_COLLECTIONS.some(key => !Array.isArray(e.rows[key])) || !e.replacementReferences)
    return block("Protezione sportiva non disponibile: verifica incompleta.");
  if (e.activeOperations.length) return block(`Operazioni in corso o da verificare: ${e.activeOperations.join(", ")}.`);
  const { rows } = e;
  const input = buildAuthoritativeCalendarInput(snapshot, command);
  const raw = new Map(snapshot.matches.map(r => [r.id, r.data]));
  const regular = input.matches.filter(m => !m.matchType || m.matchType === "regularSeason");
  const sportingById = new Map(regular.map(m => [m.id, m.matchweek]));
  const seasonId = snapshot.seasonId;
  let protectedThrough = 0;
  const mark = (value: unknown, context: string, optional = false) => {
    if (value == null && optional) return;
    if (!validCalendarWeek(value)) return block(`Riferimento giornata non verificabile: ${context}.`);
    protectedThrough = Math.max(protectedThrough, value);
  };
  const markMatch = (matchId: unknown, context: string) => {
    if (typeof matchId !== "string") return;
    const week = sportingById.get(matchId);
    if (week !== undefined) mark(week, context);
  };
  const markRefs = (value: unknown, context: string) => {
    if (value == null) return;
    if (!Array.isArray(value) || value.some(v => typeof v !== "string")) return block(`Riferimenti partita non verificabili: ${context}.`);
    value.forEach(v => markMatch(v, context));
  };
  // Published, scored or played fixtures freeze sporting membership, even if a report is missing.
  for (const m of regular) {
    const stored = raw.get(m.id);
    if (stored && (stored.published !== false || ["played", "finished", "walkover", "live"].includes(m.status) || m.homeScore != null || m.awayScore != null || (m.status === "cancelled" && m.awayTeamId !== BYE))) mark(m.matchweek, "partita storica");
  }
  for (const row of rows.matchReports) {
    const d = row.data;
    const matchId = d.matchId ?? row.id;
    if (typeof matchId !== "string") return block("Tabellino con riferimento partita non valido.");
    const existing = raw.get(matchId);
    if (!existing) return block("Tabellino stagionale senza partita verificabile.");
    if (existing.matchType === "titlePlayoff") continue;
    mark(existing.matchweek, "tabellino");
    const report = isRecord(d.data) ? d.data : undefined;
    if (report?.matchweek != null && report.matchweek !== existing.matchweek) return block("Tabellino con giornata sportiva discordante.");
  }
  for (const row of rows.disciplinaryRecords) {
    mark(row.data.lastProcessedMatchweek, "registro disciplinare", true);
    markRefs(row.data.processedSourceMatchIds, "registro disciplinare");
  }
  for (const row of rows.disciplinarySuspensions) {
    mark(row.data.sourceMatchweek, "squalifica", true);
    markMatch(row.data.sourceMatchId, "squalifica");
    const served = row.data.servedMatchweeks;
    if (served != null) {
      if (!Array.isArray(served)) return block("Giornate di squalifica scontate non verificabili.");
      served.forEach(week => mark(week, "squalifica scontata"));
    }
    markRefs(row.data.servedMatchIds, "squalifica scontata");
  }
  for (const key of ["officialCommunications", "matchweekAwards", "officialMatchweekClosures", "withdrawalWalkoverAwards"] as const)
    for (const row of rows[key]) mark(row.data.matchweek, key);
  for (const row of rows.gamesSurvivorEntries) {
    const choices = row.data.choices;
    if (choices == null) continue;
    if (!isRecord(choices)) return block("Giocate Survivor non verificabili.");
    for (const [key, choice] of Object.entries(choices)) {
      if (!isRecord(choice) || !validCalendarId(choice.matchId) || typeof choice.matchweek !== "number") return block("Giocata Survivor non verificabile.");
      const civilDate = gameWeekDate(choice.matchweek);
      if (civilDate) {
        if (key !== gameRoundKey(choice.matchweek) || choice.sessionId !== key || !sportingById.has(choice.matchId)) return block("Giocata settimanale Survivor non verificabile.");
      } else {
        if (!validCalendarWeek(choice.matchweek) || key !== `mw${choice.matchweek}` || (choice.sessionId != null && choice.sessionId !== key)) return block("Giocata Survivor non verificabile.");
        mark(choice.matchweek, "Survivor");
      }
      markMatch(choice.matchId, "Survivor");
    }
  }
  // Prediction rounds can include Championship AND other competitions. Never filter only by seasonId.
  for (const row of e.predictionRounds) {
    const d = row.data;
    if (!Array.isArray(d.selectedMatchIds) || d.selectedMatchIds.some((id: unknown) => !validCalendarId(id))) return block("Round Prediction non verificabile.");
    const civilDate = typeof d.matchweek === "number" ? gameWeekDate(d.matchweek) : null;
    if (civilDate) {
      if (d.sessionId !== gameRoundKey(d.matchweek as number) || d.weekStart !== civilDate) return block("Round settimanale Prediction non verificabile.");
    } else if (d.championshipSeasonId === seasonId) mark(d.matchweek, "Prediction");
    for (const matchId of d.selectedMatchIds) markMatch(matchId, "Prediction intercampionato");
    if (isRecord(d.competitionMatchIds)) for (const ids of Object.values(d.competitionMatchIds)) markRefs(ids, "Prediction intercampionato");
  }
  // Pending withdrawal preparation includes a signed snapshot; do not make that snapshot obsolete.
  if (snapshot.withdrawals.some(row => row.data.state === "draft_pending_activation")) return block("Ritiro in preparazione: completare o annullare la revisione prima di riorganizzare.");
  const changesPairs = command.plan.fixtures.length > 0 || command.plan.replacedMatchIds.length > 0;
  // A formal withdrawal ledger uses an exact sporting schedule. Legacy Bristol without formal ledger is still handled by C2 overlays.
  if (changesPairs && rows.withdrawalEffectLedgers.length) return rejectCandidate("Registro effetti ritiro presente: nuovi accoppiamenti richiedono revisione dedicata.");
  const affected = new Set([...command.plan.moves.map(m => m.matchId), ...command.plan.replacedMatchIds]);
  for (const key of ["withdrawalEffectLedgers", "withdrawalReviewSnapshots", "withdrawalActivationIntents"] as const) {
    for (const row of rows[key]) if ([...affected].some(id => rowRef(row, id))) return rejectCandidate("Partita inclusa in un registro o snapshot di ritiro: modifica non consentita.");
  }
  const moves = command.plan.moves.map(move => {
    const m = raw.get(move.matchId);
    if (!m || !validCalendarWeek(m.matchweek) || m.matchType === "titlePlayoff" || m.status === "live") return block("Partita da spostare non verificabile.");
    return { matchId: move.matchId, sportingMatchweek: m.matchweek,
      fromCalendarMatchweek: validCalendarWeek(m.calendarMatchweek) ? m.calendarMatchweek : m.matchweek,
      calendarMatchweek: move.toMatchweek };
  });
  const replaced = new Set(command.plan.replacedMatchIds);
  for (const matchId of replaced) {
    const m = raw.get(matchId);
    if (!m || !validCalendarWeek(m.matchweek) || m.matchweek <= protectedThrough || m.published !== false ||
        !["scheduled", "postponed"].includes(String(m.status)) || m.homeScore != null || m.awayScore != null ||
        Object.keys(m).some(key => !knownUnplayedFields.has(key))) return rejectCandidate(`Sostituzione protetta o non verificabile: ${matchId}.`);
    if (!Object.prototype.hasOwnProperty.call(e.replacementReferences, matchId) || !Array.isArray(e.replacementReferences[matchId])) return block("Verifica riferimenti sostituzione incompleta.");
    if (e.replacementReferences[matchId].length) return rejectCandidate(`Sostituzione con riferimenti collegati: ${matchId}.`);
    for (const key of SPORTING_COLLECTIONS) if (rows[key].some(row => rowRef(row, matchId))) return rejectCandidate(`Sostituzione con riferimenti storici: ${matchId}.`);
    if (e.predictionRounds.some(row => rowRef(row, matchId))) return rejectCandidate(`Sostituzione con riferimenti Prediction: ${matchId}.`);
  }
  const fixtures = command.plan.fixtures;
  if (fixtures.length > MAX_NEW_FIXTURES) return rejectCandidate("Troppi nuovi accoppiamenti per la verifica sportiva.");
  const active = new Set(input.teamIds);
  const occupied = new Map<number, Set<string>>();
  const duplicateWeeks = new Set<number>();
  const byeCounts = new Map<number, number>();
  const priorByes = new Map<number, Set<string>>();
  const touched = new Set<number>();
  const addTeam = (week: number, team: string) => {
    const set = occupied.get(week) ?? new Set<string>();
    if (set.has(team)) duplicateWeeks.add(week);
    set.add(team); occupied.set(week, set);
  };
  // Original sporting membership never changes for existing fixtures, regardless of organizational move.
  for (const m of regular) {
    if (replaced.has(m.id)) { touched.add(m.matchweek); continue; }
    const a = String(m.homeTeamId), b = String(m.awayTeamId);
    if (m.status === "cancelled") {
      if (b === BYE && active.has(a)) {
        const set = priorByes.get(m.matchweek) ?? new Set<string>();
        set.add(a); priorByes.set(m.matchweek, set);
      }
      continue;
    }
    if (active.has(a)) addTeam(m.matchweek, a);
    if (active.has(b)) addTeam(m.matchweek, b);
    if (active.has(a) !== active.has(b)) byeCounts.set(m.matchweek, (byeCounts.get(m.matchweek) ?? 0) + 1);
  }
  for (const [week, teams] of priorByes) for (const team of teams) {
    // Virtual historical Bristol byes may refer to a participant already present against the retired club.
    if (occupied.get(week)?.has(team)) continue;
    addTeam(week, team); byeCounts.set(week, (byeCounts.get(week) ?? 0) + 1);
  }
  if (!changesPairs) return { version: "sporting-v1", protectedThrough, moves, fixtures: [], replacements: [] };
  const round = (week: number) => input.format === "double_round_robin" && week >= Number(input.firstReturnMatchweek) ? 2 : 1;
  // No invented sporting weeks: prefer organizational week if open, otherwise the selected current target.
  const candidates = fixtures.map(f => [...new Set([f.matchweek, command.targetMatchweek])].filter(w => w > protectedThrough && round(w) === round(f.matchweek) && !duplicateWeeks.has(w)));
  if (candidates.some(list => !list.length)) return rejectCandidate(`Nuovi incontri non collocabili dopo la MW sportiva protetta ${protectedThrough}.`);
  const chosen: (number | undefined)[] = new Array(fixtures.length);
  const order = fixtures.map((_, i) => i).sort((a, b) => candidates[a].length - candidates[b].length || a - b);
  let nodes = 0;
  let truncated = false;
  function complete(week: number) {
    return !duplicateWeeks.has(week) && occupied.get(week)?.size === active.size && (byeCounts.get(week) ?? 0) === active.size % 2;
  }
  function assign(at: number): boolean {
    if (++nodes > MAX_ASSIGNMENT_NODES) { truncated = true; return false; }
    if (at === order.length) return [...new Set([...touched, ...chosen.filter((w): w is number => w !== undefined)])].every(complete);
    const i = order[at], f = fixtures[i];
    const teams = f.awayTeamId === BYE ? [f.homeTeamId] : [f.homeTeamId, f.awayTeamId];
    if (teams.some(t => !active.has(t))) return false;
    for (const week of candidates[i]) {
      const existing = occupied.get(week) ?? new Set<string>();
      if (teams.some(t => existing.has(t))) continue;
      const oldBye = byeCounts.get(week) ?? 0;
      const newBye = oldBye + (f.awayTeamId === BYE ? 1 : 0);
      if (newBye > active.size % 2) continue;
      teams.forEach(t => existing.add(t)); occupied.set(week, existing); byeCounts.set(week, newBye); chosen[i] = week;
      if (assign(at + 1)) return true;
      teams.forEach(t => existing.delete(t)); byeCounts.set(week, oldBye); chosen[i] = undefined;
      if (truncated) return false;
    }
    return false;
  }
  if (!assign(0)) {
    if (truncated) throw new CalendarSportingSearchLimited("Ricerca collocazione sportiva non conclusa entro il limite di sicurezza.");
    // Recovery V2: allow only a complete even, single-round-robin reorganization,
    // with no removals, withdrawals, or historical membership changes.
    if (!replaced.size && input.format === "single_round_robin" && command.targetMatchweek === active.size - 1 &&
        command.targetMatchweek > protectedThrough && !snapshot.withdrawals.length &&
        snapshot.matches.every(row => row.data.matchType !== "titlePlayoff" && row.data.calendarRecovery !== true)) {
      try {
        projectCalendarRecovery({
          format: input.format, activeTeams: input.teamIds, withdrawnTeams: input.withdrawnTeamIds ?? [],
          protectedThrough,
          seasonMatches: regular.map(m => ({ id: m.id, home: String(m.homeTeamId), away: String(m.awayTeamId),
            sportingWeek: m.matchweek, calendarWeek: m.calendarMatchweek ?? m.matchweek, status: m.status, published: m.published === true })),
          moves: moves.map(m => ({ matchId: m.matchId, toCalendarWeek: m.calendarMatchweek })),
          newFixtures: fixtures.map(f => ({ home: f.homeTeamId, away: f.awayTeamId, calendarWeek: f.matchweek })),
        });
        return { version: "sporting-v1", protectedThrough, moves, replacements: [], fixtures: fixtures.map(f => ({
          homeTeamId: f.homeTeamId, awayTeamId: f.awayTeamId, calendarMatchweek: f.matchweek,
          sportingMatchweek: command.targetMatchweek, sportingMatchweekId: `mw${command.targetMatchweek}`, calendarRecovery: true,
        })) };
      } catch { /* No relaxation for an incomplete or invalid organizational schedule. */ }
    }
    return rejectCandidate("La bozza non consente giornate sportive future complete e senza duplicazioni. Modificare la proposta.");
  }
  return { version: "sporting-v1", protectedThrough, moves, replacements: [...replaced], fixtures: fixtures.map((f, i) => ({
    homeTeamId: f.homeTeamId, awayTeamId: f.awayTeamId, calendarMatchweek: f.matchweek,
    sportingMatchweek: chosen[i]!, sportingMatchweekId: `mw${chosen[i]!}`,
  })) };
}

export function validateProtectedCalendar(snapshot: ProtectedCalendarSnapshot, command: CalendarValidationCommand): CalendarValidationResult {
  const structural = validateAuthoritativeCalendar(snapshot, command);
  if (structural.status !== "valid") return structural;
  try { return { ...structural, sporting: projectSportingCalendar(snapshot, command) }; }
  catch (error) {
    if (error instanceof CalendarValidationBlocked) return validationResult("blocked", [error.message]);
    throw error;
  }
}
