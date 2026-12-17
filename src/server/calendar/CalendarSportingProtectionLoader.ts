import type { Firestore, Transaction, DocumentData, Query } from "firebase-admin/firestore";
import type { CalendarValidationCommand } from "../../services/calendar/CalendarReorganizationValidation";
import { CalendarValidationBlocked, validateAuthoritativeCalendar, type CalendarRow, type CalendarValidationSnapshot } from "./CalendarReorganizationValidator";
import { readCalendarValidationSnapshotInTransaction } from "./CalendarReorganizationValidationLoader";
import { SPORTING_COLLECTIONS, type CalendarSportingEvidence, type ProtectedCalendarSnapshot, type SportingCollection } from "./CalendarSportingProtection";

// Limits are fail-closed. Never truncate a sporting registry and then approve a proposal.
const SEASON_LIMIT = 2000;
const PREDICTION_LIMIT = 1500;
const MAX_REPLACEMENTS = 25;
const SEASON_SUBCOLLECTIONS = new Set<SportingCollection>(["officialMatchweekClosures", "withdrawalEffectLedgers", "withdrawalWalkoverAwards", "withdrawalReviewSnapshots", "withdrawalActivationIntents"]);
const fields: Partial<Record<SportingCollection, string[]>> = {
  matchReports: ["seasonId", "matchId", "status", "data.matchweek"],
  disciplinaryRecords: ["seasonId", "lastProcessedMatchweek", "processedSourceMatchIds"],
  disciplinarySuspensions: ["seasonId", "sourceMatchweek", "sourceMatchId", "servedMatchweeks", "servedMatchIds"],
  gamesSurvivorEntries: ["seasonId", "choices"],
};

async function boundedRows(tx: Transaction, query: Query<DocumentData>, limit: number, label: string): Promise<CalendarRow[]> {
  const result = await tx.get(query.limit(limit + 1));
  if (result.size > limit) throw new CalendarValidationBlocked(`Registro ${label} oltre il limite di verifica. Nessuna autorizzazione al salvataggio.`);
  return result.docs.map(doc => ({ id: doc.id, data: doc.data() }));
}

/** Existing system-wide guard collections: no acquisition/release or mutation in C3C.2. */
export async function activeOperations(db: Firestore, tx: Transaction): Promise<string[]> {
  const [merge, archive, publication, jobs, live, regular, finals, automation, quiz] = await Promise.all([
    tx.get(db.doc("playerMergeLocks/global")),
    tx.get(db.doc("historicalArchiveLocks/global")),
    tx.get(db.collection("matchPublicationLocks").limit(1)),
    tx.get(db.collection("matchPublicationJobs").where("status", "in", ["pending", "running", "failed"]).limit(1)),
    tx.get(db.collection("liveCenterState").where("active", "==", true).limit(1)),
    tx.get(db.collection("matches").where("status", "==", "live").limit(1)),
    tx.get(db.collection("finalStageMatches").where("status", "==", "live").limit(1)),
    tx.get(db.collection("playerMergeAutomationLocks").limit(1)),
    tx.get(db.collection("gamesQuizGenerationLocks").limit(1)),
  ]);
  return [
    ...(merge.exists ? ["Player Merge"] : []), ...(archive.exists ? ["archivio storico"] : []),
    ...(!publication.empty || !jobs.empty ? ["elaborazione tabellini"] : []),
    ...(!live.empty || !regular.empty || !finals.empty ? ["partite LIVE / registro LIVE"] : []),
    ...(!automation.empty ? ["automatismi"] : []), ...(!quiz.empty ? ["generazione quiz"] : []),
  ];
}

/** Targeted legacy/direct lookups, including references in other competitions' games.
 * These are known dependencies, not an exhaustive database inventory.
 * A future apply implementation must repeat the checks inside its write transaction.
 */
export async function readCalendarReplacementReferences(db: Firestore, tx: Transaction, snapshot: CalendarValidationSnapshot, ids: readonly string[]): Promise<Record<string, string[]>> {
  if (ids.length > MAX_REPLACEMENTS) throw new CalendarValidationBlocked(`Massimo ${MAX_REPLACEMENTS} sostituzioni per verifica sportiva.`);
  const result: Record<string, string[]> = Object.create(null);
  const raw = new Map(snapshot.matches.map(r => [r.id, r.data]));
  for (const id of ids) {
    const m = raw.get(id);
    if (!m) throw new CalendarValidationBlocked("Partita da sostituire non disponibile.");
    const teamIds = [String(m.homeTeamId), String(m.awayTeamId)];
    const paths = [
      `matchReports/${id}`, `matchLineups/${id}`, `matchPolls/${id}`, `matchReportDrafts/regular_${id}`, `matchPublicationJobs/regular_${id}`,
      `galleryAlbums/${snapshot.seasonId.length}_${snapshot.seasonId}_regular_${id}`,
      ...teamIds.map(teamId => `lineupRequests/${id}__${teamId}`),
    ];
    const direct = await tx.getAll(...paths.map(path => db.doc(path)));
    const found = direct.flatMap((doc, i) => doc.exists ? [paths[i].split("/")[0]] : []);
    const scalar = ["matchReports", "matchReportDrafts", "matchLineups", "lineupRequests", "lineupAdminEdits", "lineupMessageSelections", "lineupRosterSuggestions", "lineupSuggestionPushDeliveries", "galleryAlbums", "matchPolls", "matchPublicationJobs", "mvps", "photos", "news", "ludiStudioGeneratedAssets", "notificationDispatches"];
    const lookups: { collection: string; field: string; operator: "==" | "array-contains" }[] = [
      ...scalar.map(collection => ({ collection, field: "matchId", operator: "==" as const })),
      { collection: "gamesPredictionSubmissions", field: "matchIds", operator: "array-contains" },
      { collection: "gamesPredictionRounds", field: "selectedMatchIds", operator: "array-contains" },
      { collection: "gamesVotingPolls", field: "scorePrediction.match.id", operator: "==" },
      { collection: "gamesVotingPolls", field: "manOfTheMatch.match.id", operator: "==" },
      { collection: "disciplinaryRecords", field: "processedSourceMatchIds", operator: "array-contains" },
      { collection: "disciplinarySuspensions", field: "sourceMatchId", operator: "==" },
      { collection: "disciplinarySuspensions", field: "servedMatchIds", operator: "array-contains" },
    ];
    const matches = await Promise.all(lookups.map(q => tx.get(db.collection(q.collection).where(q.field, q.operator, id).limit(1).select())));
    matches.forEach((s, i) => { if (!s.empty) found.push(lookups[i].collection); });
    result[id] = [...new Set(found)].sort();
  }
  return result;
}

/** Reusable evidence loader: the caller holds the same transaction used for the base calendar. */
export async function readCalendarSportingEvidenceInTransaction(db: Firestore, tx: Transaction, base: CalendarValidationSnapshot, replacementIds: readonly string[]): Promise<CalendarSportingEvidence> {
  const operations = await activeOperations(db, tx);
  if (operations.length) throw new CalendarValidationBlocked(`Operazioni in corso o da verificare: ${operations.join(", ")}.`);
  const season = db.collection("seasons").doc(base.seasonId);
  const [entries, predictionRounds, references] = await Promise.all([
    Promise.all(SPORTING_COLLECTIONS.map(async key => {
      let q: Query<DocumentData> = SEASON_SUBCOLLECTIONS.has(key) ? season.collection(key) : db.collection(key).where("seasonId", "==", base.seasonId);
      if (fields[key]) q = q.select(...fields[key]!);
      return [key, await boundedRows(tx, q, SEASON_LIMIT, key)] as const;
    })),
    // Round IDs belong to the Championship, but selected matches can belong to any competition.
    boundedRows(tx, db.collection("gamesPredictionRounds").select("championshipSeasonId", "matchweek", "sessionId", "weekStart", "selectedMatchIds", "competitionMatchIds", "status"), PREDICTION_LIMIT, "Prediction"),
    readCalendarReplacementReferences(db, tx, base, replacementIds),
  ]);
  const rows = Object.fromEntries(entries) as unknown as CalendarSportingEvidence["rows"];
  return { version: "sporting-v1", activeOperations: [], rows, predictionRounds, replacementReferences: references };
}

/** Read the schedule, sporting evidence, and operational guards in one consistent snapshot. */
export async function readProtectedCalendarSnapshotInTransaction(db: Firestore, tx: Transaction, command: CalendarValidationCommand): Promise<ProtectedCalendarSnapshot> {
  const base = await readCalendarValidationSnapshotInTransaction(db, tx, command.seasonId);
  // Avoid expensive dependent reads for an invalid or obsolete proposal. The caller repeats the structural check.
  if (validateAuthoritativeCalendar(base, command).status !== "valid") return base;
  return { ...base, sporting: await readCalendarSportingEvidenceInTransaction(db, tx, base, command.plan.replacedMatchIds) };
}

/** C3C.2 exposes exclusively this read-only wrapper. No save endpoint. */
export async function readProtectedCalendarSnapshot(db: Firestore, command: CalendarValidationCommand): Promise<ProtectedCalendarSnapshot> {
  return db.runTransaction(tx => readProtectedCalendarSnapshotInTransaction(db, tx, command), { readOnly: true });
}
