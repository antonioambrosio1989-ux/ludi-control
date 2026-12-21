import { FieldPath, FieldValue, type Firestore, type Transaction } from "firebase-admin/firestore";
import { assertPlayerMergeUnlocked } from "../../services/player/playerMergeWriteGuard";
import { mapMatch } from "../../lib/firestore/mappers/MatchDocumentMapper";
import { calendarApplyWriteEnabled } from "./CalendarReorganizationApplyGate";
import { readCalendarValidationSnapshotInTransaction } from "./CalendarReorganizationValidationLoader";
import { buildAuthoritativeCalendarInput, type CalendarRow } from "./CalendarReorganizationValidator";
import { activeOperations } from "./CalendarSportingProtectionLoader";
import { CalendarRoutineRejected, parseCalendarRoutineCommand, planRoutineChanges } from "../../services/calendar/CalendarRoutineOperations";
import type { CalendarRoutineCommand, CalendarRoutinePatch } from "../../services/calendar/CalendarRoutineOperations";
import { validCalendarId, validCalendarWeek } from "../../services/calendar/CalendarReorganizationValidation";
import { containsId } from "./CalendarSportingProtection";
import { gameWeekDate, gameRoundKey, romeGameDate } from "../../services/games/WeeklyGameSession";
import { assertPredictionCutoffUnchanged, assertSurvivorRoundsPreserved, assertWeeklyPredictionCutoffPreserved } from "./CalendarRoutineGameProtection";
import type { CalendarValidationSnapshot } from "./CalendarReorganizationValidator";

const reject = (message: string): never => { throw new CalendarRoutineRejected(message); };
const EVIDENCE_LIMIT = 2000;

/** A schedule edit can change a dynamic Games deadline even without changing a Game document. */
async function verifyGameAndWithdrawalEvidence(db: Firestore, tx: Transaction, snapshot: CalendarValidationSnapshot, changes: readonly CalendarRoutinePatch[]) {
  if (!changes.length) return;
  const originals = new Map(snapshot.matches.map(row => [row.id, row]));
  const relevant = changes.filter(change => {
    const old = originals.get(change.matchId)!.data;
    const patch = change.patch;
    return "published" in patch || ("date" in patch && patch.date !== old.date) || ("time" in patch && patch.time !== old.time);
  });
  const season = db.collection("seasons").doc(snapshot.seasonId);
  for (const key of ["withdrawalEffectLedgers", "withdrawalReviewSnapshots", "withdrawalActivationIntents"]) {
    const docs = await tx.get(season.collection(key).limit(EVIDENCE_LIMIT + 1));
    if (docs.size > EVIDENCE_LIMIT) reject(`Registro ${key} oltre il limite di verifica.`);
    if (docs.docs.some(doc => changes.some(change => doc.id === change.matchId || containsId(doc.data(), change.matchId))))
      reject("Partita inclusa in un registro o snapshot di ritiro: modifica non consentita.");
  }
  if (!relevant.length) return;
  // Read only Prediction rounds that reference the actual changed fixture, including other competitions.
  const rounds = new Map<string, Record<string, unknown>>();
  for (const change of relevant) {
    const docs = await tx.get(db.collection("gamesPredictionRounds").where("selectedMatchIds", "array-contains", change.matchId).limit(EVIDENCE_LIMIT + 1));
    if (docs.size > EVIDENCE_LIMIT) reject("Registro Prediction oltre il limite di verifica.");
    docs.docs.forEach(doc => rounds.set(doc.id, doc.data()));
  }
  for (const [roundId, round] of rounds) {
    if (!Array.isArray(round.selectedMatchIds) || !round.selectedMatchIds.length || round.selectedMatchIds.length > 100 ||
        !round.selectedMatchIds.every(validCalendarId)) reject(`Round Prediction non verificabile: ${roundId}.`);
    const ids = round.selectedMatchIds as string[];
    const documents = await tx.getAll(...ids.map(id => db.collection("matches").doc(id)));
    const rows = documents.flatMap(doc => doc.exists ? [{ id: doc.id, data: doc.data()! }] : []);
    const civilDate = typeof round.matchweek === "number" ? gameWeekDate(round.matchweek) : null;
    if (civilDate) {
      if (round.weekStart !== civilDate || round.sessionId !== gameRoundKey(round.matchweek as number)) reject("Round Prediction settimanale incoerente.");
      assertWeeklyPredictionCutoffPreserved(roundId, ids, round.closesAt, rows, changes);
    } else assertPredictionCutoffUnchanged(roundId, ids, rows, changes);
  }
  const configs = await tx.get(db.collection("gamesSurvivorConfigs").where("seasonId", "==", snapshot.seasonId).limit(EVIDENCE_LIMIT + 1));
  const competition = snapshot.season?.competitionId;
  const competitionConfigs = validCalendarId(competition)
    ? await tx.get(db.collection("gamesSurvivorConfigs").where("competitionId", "==", competition).limit(EVIDENCE_LIMIT + 1)) : undefined;
  const entries = await tx.get(db.collection("gamesSurvivorEntries").where("seasonId", "==", snapshot.seasonId).limit(1));
  if (configs.size > EVIDENCE_LIMIT || (competitionConfigs?.size ?? 0) > EVIDENCE_LIMIT) reject("Configurazioni Survivor oltre il limite.");
  const allConfigs = new Map([...configs.docs, ...(competitionConfigs?.docs ?? [])].map(doc => [doc.id, doc.data()]));
  const today = romeGameDate();
  // An empty edition has no sporting-round choices to protect. Frozen editions
  // already use their own immutable weekly schedule. Retain the legacy guard
  // only when real entry documents exist for a not-yet-frozen edition.
  const frozen = allConfigs.size > 0 && [...allConfigs.values()].every(config =>
    config.weeklyState?.seasonId === snapshot.seasonId && Array.isArray(config.weeklyState.legacyRounds) &&
    Array.isArray(config.weeklyState.rounds) && typeof config.weeklyState.startDate === "string" && config.weeklyState.startDate <= today);
  if (!frozen) {
    // Older entries may have no seasonId field. The runtime scopes them by
    // document ID, so use the same prefix as a second, bounded check.
    let hasLegacyEntries = !entries.empty;
    if (!hasLegacyEntries) {
      for (const id of allConfigs.keys()) {
        const prefix = `${id}_${snapshot.seasonId}_`;
        const found = await tx.get(db.collection("gamesSurvivorEntries")
          .orderBy(FieldPath.documentId()).startAt(prefix).endBefore(prefix.slice(0, -1) + "`").limit(1));
        if (!found.empty) { hasLegacyEntries = true; break; }
      }
    }
    if (hasLegacyEntries) assertSurvivorRoundsPreserved(snapshot.matches, changes);
  }
}

/** Do not make a late, previously invisible fixture enter an already processed sporting week. */
async function verifyPublicationHistory(db: Firestore, tx: Transaction, snapshot: CalendarValidationSnapshot, changes: readonly CalendarRoutinePatch[]) {
  const newIds = new Set(changes.filter(change => "published" in change.patch).map(change => change.matchId));
  if (!newIds.size) return;
  const newRows = snapshot.matches.filter(row => newIds.has(row.id));
  // Recovery additions have no historical sporting membership. Pending evidence and
  // scheduled kickoff are still verified by the transaction before publication.
  const weeks = newRows.filter(row => row.data.calendarRecovery !== true).map(row => row.data.matchweek as number);
  if (!weeks.length) return;
  const minWeek = Math.min(...weeks);
  if (snapshot.matches.some(row => row.data.matchType !== "titlePlayoff" && validCalendarWeek(row.data.matchweek) &&
      row.data.matchweek >= minWeek && (["played", "finished", "walkover"].includes(String(row.data.status)) ||
      row.data.homeScore != null || row.data.awayScore != null))) reject("Giornata sportiva già disputata: pubblicazione retroattiva non consentita.");
  const season = db.collection("seasons").doc(snapshot.seasonId);
  const queries = [
    season.collection("officialMatchweekClosures").select("matchweek"),
    db.collection("officialCommunications").where("seasonId", "==", snapshot.seasonId).select("matchweek"),
    db.collection("matchweekAwards").where("seasonId", "==", snapshot.seasonId).select("matchweek"),
    db.collection("disciplinaryRecords").where("seasonId", "==", snapshot.seasonId).select("lastProcessedMatchweek"),
  ];
  const histories = await Promise.all(queries.map(query => tx.get(query.limit(EVIDENCE_LIMIT + 1))));
  if (histories.some(rows => rows.size > EVIDENCE_LIMIT)) reject("Storico sportivo oltre il limite di verifica.");
  if (histories.some(rows => rows.docs.some(doc => {
    const d = doc.data();
    return (validCalendarWeek(d.matchweek) && d.matchweek >= minWeek) ||
      (validCalendarWeek(d.lastProcessedMatchweek) && d.lastProcessedMatchweek >= minWeek);
  }))) reject("Giornata sportiva già elaborata: pubblicazione retroattiva non consentita.");
}

/** Check live historical references, not only the UI status. A postponed report is compatible with rescheduling. */
async function verifyPendingEvidence(db: Firestore, tx: Transaction, id: string, seasonId: string, sportingWeek: number): Promise<void> {
  const [direct, legacy, processed, source, served] = await Promise.all([
    tx.get(db.collection("matchReports").doc(id)),
    tx.get(db.collection("matchReports").where("matchId", "==", id).limit(3)),
    tx.get(db.collection("disciplinaryRecords").where("processedSourceMatchIds", "array-contains", id).limit(1)),
    tx.get(db.collection("disciplinarySuspensions").where("sourceMatchId", "==", id).limit(1)),
    tx.get(db.collection("disciplinarySuspensions").where("servedMatchIds", "array-contains", id).limit(1)),
  ]);
  if (!processed.empty || !source.empty || !served.empty) reject(`Partita ${id} già utilizzata ai fini disciplinari.`);
  const reports = new Map(legacy.docs.map(d => [d.id, d.data()]));
  if (direct.exists) reports.set(direct.id, direct.data()!);
  for (const report of reports.values()) {
    if ((report.seasonId != null && report.seasonId !== seasonId) || (report.matchId != null && report.matchId !== id) ||
        (report.data?.matchweek != null && report.data.matchweek !== sportingWeek) ||
        report.data?.status !== "postponed") reject(`Tabellino storico o in elaborazione: ${id}.`);
  }
  if (reports.size > 1) reject(`Tabellini duplicati: ${id}.`);
}

/** Fail closed on raw placement fields, including records that the public mapper would otherwise normalize. */
function strictMapped(row: CalendarRow) {
  const m = row.data;
  if (!validCalendarWeek(m.matchweek) || (m.calendarMatchweek !== undefined && !validCalendarWeek(m.calendarMatchweek)) ||
      (m.matchType !== undefined && m.matchType !== "regularSeason" && m.matchType !== "titlePlayoff") ||
      (m.matchType === "titlePlayoff" && m.calendarMatchweek !== undefined)) reject(`Collocazione non verificabile: ${row.id}.`);
  if (m.published !== undefined && typeof m.published !== "boolean") reject(`Pubblicazione non verificabile: ${row.id}.`);
  return mapMatch(row.id, m);
}

/** Same C4.2A transaction and fail-closed environment/database gate as the reorganization. */
export async function runCalendarRoutineOnAuthorizedDb(db: Firestore, uid: string, input: CalendarRoutineCommand): Promise<{ status: "saved"; changedMatchIds: string[] }> {
  if (!calendarApplyWriteEnabled(process.env, db)) reject("Operazione calendario non abilitata per questo ambiente e database.");
  const c = parseCalendarRoutineCommand(input);
  return db.runTransaction(async tx => {
    await assertPlayerMergeUnlocked(db, tx);
    const admin = await tx.get(db.collection("admins").doc(uid));
    if (!admin.exists || admin.data()?.active !== true) reject("Accesso amministratore non più attivo.");
    const snapshot = await readCalendarValidationSnapshotInTransaction(db, tx, c.seasonId);
    const model = buildAuthoritativeCalendarInput(snapshot, { seasonId: c.seasonId, targetMatchweek: c.kind === "publish" ? c.matchweek : 1,
      includeIncompleteWeeks: false, baseline: "", plan: { moves: [], fixtures: [], replacedMatchIds: [] } });
    if (snapshot.withdrawals.some(row => row.data.state === "draft_pending_activation")) reject("Ritiro in preparazione: completare o annullare la revisione.");
    const operations = await activeOperations(db, tx);
    if (operations.length) reject(`Operazioni in corso o da verificare: ${operations.join(", ")}.`);
    const matches = snapshot.matches.map(strictMapped);
    const changes = planRoutineChanges(matches, c);
    const byId = new Map(matches.map(m => [m.id, m]));
    const activeTeams = new Set(model.teamIds);
    const rawById = new Map(snapshot.matches.map(row => [row.id, row.data]));
    for (const change of changes) {
      const m = byId.get(change.matchId)!;
      if (typeof rawById.get(m.id)?.published !== "boolean") reject(`Stato pubblicazione storico non verificabile: ${m.id}.`);
      if (!activeTeams.has(String(m.homeTeamId)) || !activeTeams.has(String(m.awayTeamId))) reject(`Squadra non attiva nella partita ${m.id}.`);
    }
    // All reads finish before any writes. The same transaction rereads the complete season query on retry.
    for (const change of changes) await verifyPendingEvidence(db, tx, change.matchId, c.seasonId, byId.get(change.matchId)!.matchweek);
    await verifyPublicationHistory(db, tx, snapshot, changes);
    await verifyGameAndWithdrawalEvidence(db, tx, snapshot, changes);
    for (const change of changes) tx.update(db.collection("matches").doc(change.matchId), { ...change.patch, updatedAt: FieldValue.serverTimestamp() });
    return { status: "saved" as const, changedMatchIds: changes.map(m => m.matchId) };
  });
}
