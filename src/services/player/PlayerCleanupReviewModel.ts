import type { buildPlayerCleanupAudit } from "./PlayerCleanupReadModel";

type Audit = ReturnType<typeof buildPlayerCleanupAudit>;
export type CleanupReviewEntry = Audit["entries"][number];
export type CleanupReviewReport = Audit & { documentsRead: number; consistentSnapshot: false };
export type CleanupFilter = "candidate" | "review" | "protected" | "all" | "selected";
export const CLEANUP_PAGE_SIZE = 25;

const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const strings = (v: unknown) => Array.isArray(v) && v.every(x => typeof x === "string");
const finite = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const hasStrings = (v: Record<string,unknown>, keys: string[]) => keys.every(k => typeof v[k] === "string");
const hasCounts = (v: Record<string,unknown>, keys: string[]) => keys.every(k => count(v[k]));
function validEntry(v: unknown): v is CleanupReviewEntry {
  if (!record(v) || !hasStrings(v,["playerId","firstName","lastName"]) || !v.playerId ||
      !["candidate","review","protected"].includes(String(v.category)) || v.canDelete !== false ||
      typeof v.eligibleForReview !== "boolean" || !strings(v.reasons) || !strings(v.reviewReasons) ||
      !hasCounts(v,["knownAppearances","upperAppearances","publishedReportAppearances","importedAppearances","goalsFromReports","assistsFromReports"]) ||
      Number(v.upperAppearances) < Number(v.knownAppearances) ||
      !(v.birthYear === null || count(v.birthYear)) || !(v.photoUrl === null || typeof v.photoUrl === "string")) return false;
  return Array.isArray(v.matches) && v.matches.every(m => record(m) &&
    hasStrings(m,["matchId","seasonId","seasonName","homeTeam","awayTeam","date","status"]) &&
    ["regularSeason","finalStage"].includes(String(m.phase)) &&
    hasCounts(m,["goals","assists","yellowCards","redCards"]) && typeof m.mvp === "boolean" &&
    (m.vote === null || finite(m.vote))) &&
    Array.isArray(v.memberships) && v.memberships.every(m=>record(m)&&hasStrings(m,["phase","seasonId","seasonName","teamId","teamName","status"])) &&
    Array.isArray(v.historical) && v.historical.every(m=>record(m)&&hasStrings(m,["seasonId","seasonName"])&&hasCounts(m,["count","goals","assists"])) &&
    Array.isArray(v.references) && v.references.every(m=>record(m)&&hasStrings(m,["collection","id"])) &&
    record(v.referenceCounts) && Object.values(v.referenceCounts).every(count);
}

/** Refuse stale competition, incomplete payloads and any unexpected authorization. */
export function parseCleanupReviewReport(value: unknown, competitionId: string): CleanupReviewReport {
  if (!record(value) || value.competitionId !== competitionId || value.maxAppearances !== 5 ||
    value.diagnosticOnly !== true || value.deletionAuthorized !== false || value.consistentSnapshot !== false ||
    !count(value.documentsRead) || !Array.isArray(value.entries) || !value.entries.every(validEntry) ||
    !record(value.counts) || !hasCounts(value.counts,["total","candidate","review","protected"])) {
    throw new Error("Risposta diagnostica non valida. Riprova l’analisi.");
  }
  const entries = value.entries as CleanupReviewEntry[];
  const counts = value.counts;
  if (new Set(entries.map(e=>e.playerId)).size !== entries.length || counts.total !== entries.length ||
    (["candidate","review","protected"] as const).some(category=>counts[category]!==entries.filter(e=>e.category===category).length)) {
    throw new Error("Risultati diagnostici incoerenti. Riprova l’analisi.");
  }
  return value as unknown as CleanupReviewReport;
}
export function canSelectForReview(entry: CleanupReviewEntry): boolean {
  return entry.category === "candidate" && entry.eligibleForReview === true && entry.canDelete === false &&
    count(entry.knownAppearances) && count(entry.upperAppearances) &&
    entry.knownAppearances <= entry.upperAppearances && entry.upperAppearances <= 5 &&
    entry.reasons.length === 0 && entry.reviewReasons.length === 0;
}

export function changeCleanupSelection(entries: CleanupReviewEntry[], selected: string[], id: string, checked: boolean): string[] {
  const valid = new Set(entries.filter(canSelectForReview).map(e => e.playerId));
  const result = new Set(selected.filter(s => valid.has(s)));
  if (checked && valid.has(id)) result.add(id);
  else result.delete(id);
  return [...result];
}

const normalize = (v: string) => v.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().trim().replace(/\s+/g," ");
export function filterCleanupEntries(entries: CleanupReviewEntry[], filter: CleanupFilter, query: string, selected: readonly string[]) {
  const q = normalize(query);
  const selectedIds = new Set(selected);
  return entries.filter(e => (filter === "all" ||
    (filter === "selected" ? selectedIds.has(e.playerId) && canSelectForReview(e) : e.category === filter)) &&
    (!q || normalize(`${e.firstName} ${e.lastName}`).includes(q) ||
      normalize(`${e.lastName} ${e.firstName}`).includes(q) || normalize(e.playerId).includes(q)));
}

export function appearanceLabel(entry: CleanupReviewEntry) {
  return entry.knownAppearances === entry.upperAppearances ? String(entry.knownAppearances) : `${entry.knownAppearances}–${entry.upperAppearances}`;
}

const reasons: Record<string,string> = {
  CLASSIFICA_STORICA_TOP20:"Classifica marcatori storica Top 20", GIA_ARCHIVIATO:"Profilo già archiviato",
  HALL_OF_FAME:"Hall of Fame", IDENTITA_GIA_PROTETTA:"Identità già protetta", MVP_PARTITA:"MVP di almeno una partita",
  OLTRE_CINQUE_PRESENZE:"Più di 5 presenze complessive", PREMIO_MATCHWEEK:"Premio di giornata (MVP, Top Five o altro)",
  PREMIO_VOTAZIONE:"Vincitore di una votazione", RICONOSCIMENTI_PROFILO:"Riconoscimenti nel profilo",
  ROSA_ATTIVA:"Inserito in una rosa attiva", ROSA_FASI_FINALI:"Inserito in una rosa delle fasi finali aperte",
  ARCHIVIO_STORICO_DA_VERIFICARE:"Statistiche storiche da verificare", ARCHIVIO_STORICO_DUPLICATO:"Record storico duplicato",
  ARCHIVIO_STORICO_NON_VERIFICABILE:"Dati storici non verificabili", IMPORT_STORICO_SENZA_TOTALI:"Import storico senza totali",
  MVP_IN_VERSIONE_STORICA:"MVP in una versione storica", PARTITA_O_STAGIONE_NON_VERIFICABILE:"Partita o stagione non verificabile",
  PREMIO_STORICO_SENZA_ID:"Premio storico associato solo al nome", RIFERIMENTO_SOLO_IN_VERSIONE_STORICA:"Riferimento in una versione storica",
  RIFERIMENTO_TABELLINO_SENZA_PRESENZA_CERTA:"Riferimento nel tabellino senza presenza certa",
  ROSA_O_STAGIONE_NON_VERIFICABILE:"Rosa o stagione non verificabile", SOGLIA_NON_CERTIFICABILE:"Soglia di 5 presenze non certificabile",
  SOVRAPPOSIZIONE_ARCHIVIO_TABELLINI:"Possibile sovrapposizione tra archivio e tabellini", SQUALIFICA_DA_VERIFICARE:"Squalifica da verificare",
  STATO_ROSA_NON_VERIFICABILE:"Stato della rosa non verificabile", STATO_TABELLINO_NON_VERIFICABILE:"Stato del tabellino non verificabile",
  TABELLINO_DUPLICATO:"Tabellino duplicato", TABELLINO_NON_PUBBLICATO:"Tabellino non pubblicato",
};
const collections: Record<string,string> = {
  seasonPlayers:"Rose regular season", finalStagePlayers:"Rose fasi finali", matchReports:"Tabellini regular season",
  finalStageMatchReports:"Tabellini fasi finali", matchReportDrafts:"Bozze tabellini", reportVersions:"Versioni dei tabellini",
  historicalPlayerSeasonStats:"Archivio statistiche storiche", hallOfFame:"Hall of Fame", hallOfChampions:"Hall of Champions",
  matchweekAwards:"Premi di giornata", mvps:"MVP", bestOfTheMonth:"Premi mensili",
  disciplinaryRecords:"Registro disciplinare", disciplinarySuspensions:"Squalifiche", seasonTransfers:"Trasferimenti",
  seasonPlayerKeys:"Registro rose", playerIdentityKeys:"Registro identità", playerMergeTombstones:"Registro unioni",
  lineupAdminEdits:"Storico modifiche convocazioni", matchLineups:"Formazioni", lineupRequests:"Richieste formazioni", lineupRosterSuggestions:"Suggerimenti formazioni",
  gamesVotingPolls:"Votazioni", gamesBuildXiSubmissions:"Formazioni Games", fantasyPlayers:"Giocatori fantacalcio",
  fantasyPlayerScores:"Punteggi fantacalcio", fantasyTeams:"Squadre fantacalcio", fantasyFormations:"Formazioni fantacalcio",
  officialCommunications:"Comunicati", finalStageOfficialCommunications:"Comunicati fasi finali",
  matchPolls:"Sondaggi partite", gamesQuizQuestions:"Quiz Games", ludiStudioGeneratedAssets:"Contenuti Ludi Studio",
};
export const cleanupCollectionLabel = (key:string) => collections[key] ?? key;
export function cleanupReasonLabel(reason:string) {
  const [code, collection] = reason.split(":");
  if (code === "RICONOSCIMENTO_STORICO" && collection) return "Riconoscimento storico: " + cleanupCollectionLabel(collection);
  if (code === "RIFERIMENTI_OPERATIVI" && collection) return "Riferimenti operativi: " + cleanupCollectionLabel(collection);
  return reasons[reason] ?? reason.replaceAll("_"," ");
}
