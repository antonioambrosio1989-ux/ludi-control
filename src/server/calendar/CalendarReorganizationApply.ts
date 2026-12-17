import { createHash } from "node:crypto";
import { LUDI_HISTORICAL_BYE_TEAM_ID as BYE } from "../../services/calendar/LudiHistoricalByes";
import { validCalendarId, type CalendarValidationCommand, type CalendarSportingProjection } from "../../services/calendar/CalendarReorganizationValidation";
import { parseCalendarApplyCommand, type CalendarApplyCommand, type CalendarApplyReceipt, type CalendarApplyFailure } from "../../services/calendar/CalendarReorganizationApply";
import { validateProtectedCalendar, type ProtectedCalendarSnapshot } from "./CalendarSportingProtection";

/** Deliberately below Firestore's transaction limits. Oversized transactions must fail, never split. */
export const MAX_APPLY_CHANGES = 100;
export const CALENDAR_APPLY_AUDIT_COLLECTION = "calendarReorganizationAudits";
export const CALENDAR_APPLY_VERSION = "calendar-apply-emulator-v1";
export class CalendarApplyRejected extends Error {
  constructor(readonly status: CalendarApplyFailure["status"], readonly issues: string[]) {
    super(issues.join(" "));
  }
}
const reject = (message: string): never => { throw new CalendarApplyRejected("blocked", [message]); };

type Data = Record<string, unknown>;
export type CalendarApplyWriteSet = {
  projection: CalendarSportingProjection;
  moves: { id: string; before: Data; calendarMatchweek: number }[];
  replacements: { id: string; before: Data }[];
  fixtures: { id: string; data: Data }[];
};
export type CalendarApplyAudit = {
  version: typeof CALENDAR_APPLY_VERSION;
  status: "applied";
  commandDigest: string;
  adminUid: string;
  seasonId: string;
  protectedThrough: number;
  targetMatchweek: number;
  movedMatchIds: string[];
  removedMatchIds: string[];
  createdMatchIds: string[];
  backups: number;
};
export type CalendarApplyBackup = { matchId: string; seasonId: string; action: "move" | "replace"; before: Data; calendarMatchweek?: number };

/** Production adapter must execute ALL these reads and writes in a single transaction. */
export interface CalendarApplyTransaction {
  isAdminActive(uid: string): Promise<boolean>;
  readAudit(auditId: string): Promise<Data | null>;
  readSnapshot(command: CalendarValidationCommand): Promise<ProtectedCalendarSnapshot>;
  createAudit(auditId: string, audit: CalendarApplyAudit): void;
  createBackup(auditId: string, backup: CalendarApplyBackup): void;
  moveMatch(id: string, calendarMatchweek: number): void;
  removeMatch(id: string): void;
  createMatch(id: string, data: Data): void;
}
export interface CalendarApplyStore {
  run<T>(callback: (tx: CalendarApplyTransaction) => Promise<T>): Promise<T>;
}

export function calendarApplyDigest(uid: string, command: CalendarApplyCommand): string {
  return createHash("sha256").update(JSON.stringify([CALENDAR_APPLY_VERSION, uid, command])).digest("hex");
}

/** Reuse C2/C3C.2, do not trust a client-provided calendar, scores, fixture IDs or sporting weeks. */
export function buildCalendarApplyWriteSet(snapshot: ProtectedCalendarSnapshot, command: CalendarApplyCommand, digest: string): CalendarApplyWriteSet {
  const c = command.validation;
  const size = c.plan.moves.length + c.plan.fixtures.length + c.plan.replacedMatchIds.length;
  if (size === 0 || size > MAX_APPLY_CHANGES) reject(`Massimo ${MAX_APPLY_CHANGES} modifiche per singola transazione.`);
  const result = validateProtectedCalendar(snapshot, c);
  if (result.status !== "valid") throw new CalendarApplyRejected(result.status, result.issues);
  const projection = result.sporting;
  if (!projection) return reject("Proiezione sportiva non disponibile.");
  if (JSON.stringify(projection) !== command.reviewedSporting) throw new CalendarApplyRejected("stale", ["La proiezione sportiva è cambiata. Ripetere la verifica e confermare la nuova bozza."]);
  if (!/^[a-f0-9]{64}$/.test(digest)) return reject("Identificativo transazione non valido.");
  const originals = new Map(snapshot.matches.map(row => [row.id, row.data]));
  if (originals.size !== snapshot.matches.length) return reject("Partite duplicate nello snapshot.");
  const before = (id: string) => {
    const data = originals.get(id);
    if (!data || data.seasonId !== c.seasonId || (data.matchType !== undefined && data.matchType !== "regularSeason"))
      return reject(`Partita originale non verificabile: ${id}.`);
    return data;
  };
  const moves = projection.moves.map(move => {
    const data = before(move.matchId);
    if (data.matchweek !== move.sportingMatchweek || (data.calendarMatchweek ?? data.matchweek) !== move.fromCalendarMatchweek)
      return reject("Riferimento organizzativo o sportivo discordante.");
    return { id: move.matchId, before: data, calendarMatchweek: move.calendarMatchweek };
  });
  const replacements = projection.replacements.map(id => ({ id, before: before(id) }));
  const fixtures = projection.fixtures.map((f, index) => {
    const isBye = f.awayTeamId === BYE;
    // Current C2/C3B treat rest records as fixed. Do not create a rest with conflicting placements.
    if (isBye && f.calendarMatchweek !== f.sportingMatchweek) return reject("Riposo con giornata organizzativa e sportiva diverse: modificare la proposta.");
    const data: Data = {
      seasonId: c.seasonId, matchType: "regularSeason", matchweek: f.sportingMatchweek,
      matchweekId: f.sportingMatchweekId, homeTeamId: f.homeTeamId, awayTeamId: f.awayTeamId,
      ...(f.calendarRecovery ? { calendarRecovery: true, calendarMatchweek: f.calendarMatchweek } : f.calendarMatchweek !== f.sportingMatchweek ? { calendarMatchweek: f.calendarMatchweek } : {}),
      // A new pairing has no approved slot yet. Do not invent dates, times or results.
      date: "", time: isBye ? "00:00" : "", venue: isBye ? "RIPOSO" : "Centro Sportivo Ludi",
      status: isBye ? "cancelled" : "postponed", published: false, ...(isBye ? { isBye: true } : {}),
    };
    const id = `reorg-${digest}-${index + 1}`;
    if (originals.has(id)) return reject("Identificativo del nuovo incontro già utilizzato.");
    return { id, data };
  });
  return { projection, moves, replacements, fixtures };
}

function auditReceipt(auditId: string, audit: Data, uid: string, command: CalendarApplyCommand, digest: string, replayed: boolean): CalendarApplyReceipt {
  const ids = (value: unknown): value is string[] => Array.isArray(value) && value.every(validCalendarId);
  if (audit.version !== CALENDAR_APPLY_VERSION || audit.status !== "applied" || audit.commandDigest !== digest || audit.adminUid !== uid ||
      audit.seasonId !== command.validation.seasonId || !ids(audit.movedMatchIds) || !ids(audit.removedMatchIds) || !ids(audit.createdMatchIds) ||
      audit.movedMatchIds.length !== command.validation.plan.moves.length || audit.removedMatchIds.length !== command.validation.plan.replacedMatchIds.length ||
      audit.createdMatchIds.length !== command.validation.plan.fixtures.length || audit.backups !== audit.movedMatchIds.length + audit.removedMatchIds.length ||
      JSON.stringify(audit.movedMatchIds) !== JSON.stringify(command.validation.plan.moves.map(move => move.matchId)) ||
      JSON.stringify(audit.removedMatchIds) !== JSON.stringify(command.validation.plan.replacedMatchIds) ||
      audit.createdMatchIds.some((id, i) => id !== `reorg-${digest}-${i + 1}`)) return reject("Registro di riorganizzazione non verificabile.");
  return { status: "applied", auditId, replayed, movedMatchIds: audit.movedMatchIds, removedMatchIds: audit.removedMatchIds,
    createdMatchIds: audit.createdMatchIds, backups: audit.backups as number };
}

/** No writes or side effects outside the transaction callback. Retries repeat every validation. */
export async function applyCalendarReorganization(store: CalendarApplyStore, uid: string, input: unknown): Promise<CalendarApplyReceipt> {
  if (!validCalendarId(uid) || uid.length > 128) return reject("Amministratore non valido.");
  const command = parseCalendarApplyCommand(input);
  const digest = calendarApplyDigest(uid, command);
  const auditId = `reorg-${digest}`;
  return store.run(async tx => {
    if (!await tx.isAdminActive(uid)) return reject("Amministratore non più autorizzato.");
    const previous = await tx.readAudit(auditId);
    if (previous) return auditReceipt(auditId, previous, uid, command, digest, true);
    const snapshot = await tx.readSnapshot(command.validation);
    const set = buildCalendarApplyWriteSet(snapshot, command, digest);
    const audit: CalendarApplyAudit = {
      version: CALENDAR_APPLY_VERSION, status: "applied", commandDigest: digest, adminUid: uid,
      seasonId: command.validation.seasonId, targetMatchweek: command.validation.targetMatchweek, protectedThrough: set.projection.protectedThrough,
      movedMatchIds: set.moves.map(m => m.id), removedMatchIds: set.replacements.map(m => m.id),
      createdMatchIds: set.fixtures.map(f => f.id), backups: set.moves.length + set.replacements.length,
    };
    // A write failure anywhere (including the audit or backup) aborts ALL changes.
    tx.createAudit(auditId, audit);
    for (const move of set.moves) {
      tx.createBackup(auditId, { matchId: move.id, seasonId: audit.seasonId, action: "move", before: move.before, calendarMatchweek: move.calendarMatchweek });
      tx.moveMatch(move.id, move.calendarMatchweek);
    }
    for (const replacement of set.replacements) {
      tx.createBackup(auditId, { matchId: replacement.id, seasonId: audit.seasonId, action: "replace", before: replacement.before });
      tx.removeMatch(replacement.id);
    }
    for (const fixture of set.fixtures) tx.createMatch(fixture.id, fixture.data);
    return auditReceipt(auditId, audit, uid, command, digest, false);
  });
}
