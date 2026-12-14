import type { Firestore, Transaction } from "firebase-admin/firestore";
import { MAX_VALIDATION_MATCHES, MAX_VALIDATION_TEAMS, validCalendarId } from "../../services/calendar/CalendarReorganizationValidation";
import { CalendarValidationBlocked, calendarRegisteredTeamIds, type CalendarValidationSnapshot } from "./CalendarReorganizationValidator";

/** Read-only snapshot transaction. No writes, locks, timestamps, rate-limit documents or backups. */
export async function readCalendarValidationSnapshot(db: Firestore, seasonId: string): Promise<CalendarValidationSnapshot> {
  return db.runTransaction(tx => readCalendarValidationSnapshotInTransaction(db, tx, seasonId), { readOnly: true });
}

/** All callers must supply the transaction that also reads the sporting guards. */
export async function readCalendarValidationSnapshotInTransaction(db: Firestore, tx: Transaction, seasonId: string): Promise<CalendarValidationSnapshot> {
  if (!validCalendarId(seasonId)) throw new CalendarValidationBlocked("Stagione non valida.");
  const ref = db.collection("seasons").doc(seasonId);
  const seasonDoc = await tx.get(ref);
  const season = seasonDoc.data();
  if (!seasonDoc.exists || !season || (season.status !== "active" && season.status !== "draft") || season.regularSeasonClosed === true) {
    throw new CalendarValidationBlocked("Stagione non disponibile o regular season chiusa.");
  }
  const [entries, withdrawals, matches] = await Promise.all([
    tx.get(ref.collection("teamEntries").limit(MAX_VALIDATION_TEAMS + 1)),
    tx.get(ref.collection("withdrawalRegistrations").limit(MAX_VALIDATION_TEAMS + 1)),
    // Do not use orderBy: it silently excludes documents missing the ordered field.
    tx.get(db.collection("matches").where("seasonId", "==", seasonId).limit(MAX_VALIDATION_MATCHES + 1)),
  ]);
  if (matches.size > MAX_VALIDATION_MATCHES) throw new CalendarValidationBlocked("Calendario oltre il limite di verifica.");
  const teamEntries = entries.docs.map(doc => ({ id: doc.id, data: doc.data() }));
  const withdrawalRows = withdrawals.docs.map(doc => ({ id: doc.id, data: doc.data() }));
  const ids = calendarRegisteredTeamIds(teamEntries, withdrawalRows);
  const teamDocs = ids.length ? await tx.getAll(...ids.map(id => db.collection("teams").doc(id))) : [];
  let competition: CalendarValidationSnapshot["competition"];
  if (season.competitionId != null) {
    if (!validCalendarId(season.competitionId)) throw new CalendarValidationBlocked("Competizione non valida.");
    const doc = await tx.get(db.collection("competitions").doc(season.competitionId));
    const data = doc.data();
    if (!doc.exists || !data) throw new CalendarValidationBlocked("Competizione non disponibile.");
    competition = { id: doc.id, data };
  }
  return { seasonId, season, teamEntries, withdrawals: withdrawalRows, competition,
    teams: teamDocs.flatMap(doc => {
      const data = doc.data(); return doc.exists && data ? [{ id: doc.id, data }] : [];
    }),
    matches: matches.docs.map(doc => ({ id: doc.id, data: doc.data() })),
  };
}
