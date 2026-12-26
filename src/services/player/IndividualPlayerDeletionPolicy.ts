/**
 * M04C1: pure policy for trusted, competition-scoped server evidence.
 * This module is NOT an authorization boundary and never writes data.
 * The future adapter must resolve all references and re-read evidence before execution.
 */
export type DeletionMode = "season" | "definitive";
export type CareerStats = {
  appearances: number; goals: number; assists: number;
  yellowCards: number; redCards: number;
};
export type SeasonCareerEvidence = {
  competitionId: string;
  seasonId: string;
  seasonLabel: string;
  state: "active" | "completed" | "draft";
  hasReferences: boolean;
  teams: readonly { teamId: string; name: string }[];
  // Legacy imported team names are inspection-only: never manufacture IDs.
  historicalTeamLabels?: readonly string[];
  // A reconciled total, never an unverified sum of imported and report stats.
  stats: CareerStats | null;
};
export type RosterEvidence = {
  competitionId: string; seasonId: string; teamId: string; teamName: string;
  playerId: string; phase: "regularSeason" | "finalStage";
  rosterActive: boolean; teamActive: boolean;
};
export type RecognitionEvidence = {
  competitionId: string; playerId: string; seasonId: string;
  seasonLabel: string; label: string;
  source: "match" | "weekly" | "monthly" | "seasonal" | "historical";
  status: "confirmed" | "unresolved";
};
export type IndividualDeletionEvidence = {
  competitionId: string; currentSeasonId: string | null; playerId: string;
  // Only a trusted complete competition-season inventory can establish absence.
  noCurrentSeasonVerified?: true;
  profile: { competitionId: string; playerId: string; name: string } | null;
  complete: boolean;
  // Actual same-ID references outside scope or identities still to resolve.
  unresolvedReferences: readonly string[];
  seasons: readonly SeasonCareerEvidence[];
  memberships: readonly RosterEvidence[];
  recognitions: readonly RecognitionEvidence[];
};
export type DeletionClassification =
  "BLOCKED_ACTIVE_ROSTER" | "BLOCKED_AWARD" | "REVIEW" |
  "B1" | "B2" | "B3" | "BLOCKED_CURRENT_SEASON" | "NO_CURRENT_PARTICIPATION";
export type IndividualDeletionDecision = {
  classification: DeletionClassification;
  name: string;
  message: string;
  mode: DeletionMode;
  target: "currentSeason" | "competitionProfile" | null;
  requiredConfirmation: "ELIMINA" | null;
  career: readonly SeasonCareerEvidence[];
  totals: CareerStats | null;
  inspectionWarnings: readonly string[];
  currentParticipation: boolean;
  priorHistory: boolean;
  // A preview never authorizes an operation.
  deletionAuthorized: false;
};
const statsKeys = ["appearances", "goals", "assists", "yellowCards", "redCards"] as const;
const nonempty = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const validStats = (v: CareerStats | null): boolean =>
  v === null || (typeof v === "object" && statsKeys.every(k => Number.isSafeInteger(v[k]) && v[k] >= 0));

export function evaluateIndividualPlayerDeletion(
  e: IndividualDeletionEvidence, mode: DeletionMode
): IndividualDeletionDecision {
  const name = nonempty(e.profile?.name) ? e.profile.name : "Giocatore";
  const base = { name, mode, deletionAuthorized: false as const };
  const blank = {
    career: [] as SeasonCareerEvidence[], totals: null, inspectionWarnings: [] as string[],
    currentParticipation: false, priorHistory: false
  };
  const review = (message: string): IndividualDeletionDecision => ({
    ...base, ...blank, classification: "REVIEW", message,
    target: null, requiredConfirmation: null
  });
  if (!nonempty(e.competitionId) || !nonempty(e.playerId) ||
      !e.profile || e.profile.playerId !== e.playerId || e.profile.competitionId !== e.competitionId ||
      !nonempty(e.profile.name) || !["season", "definitive"].includes(mode))
    return review("Identità o ambito non verificati.");
  const bySeason = new Map<string, SeasonCareerEvidence>();
  for (const s of e.seasons) {
    if (s.competitionId !== e.competitionId || !nonempty(s.seasonId) ||
        !nonempty(s.seasonLabel) || bySeason.has(s.seasonId) ||
        !["active", "completed", "draft"].includes(s.state) ||
        typeof s.hasReferences !== "boolean" || !validStats(s.stats) ||
        s.teams.some(t => !nonempty(t.teamId) || !nonempty(t.name)) ||
        new Set(s.teams.map(t => t.teamId)).size !== s.teams.length ||
        (s.historicalTeamLabels !== undefined && (!Array.isArray(s.historicalTeamLabels) ||
          s.state !== "completed" || s.historicalTeamLabels.some(t => !nonempty(t)) ||
          new Set(s.historicalTeamLabels).size !== s.historicalTeamLabels.length)) ||
        (!s.hasReferences && (s.teams.length > 0 || (s.historicalTeamLabels?.length ?? 0) > 0 || (s.stats !== null && statsKeys.some(k => s.stats![k] !== 0)))))
      return review("Evidenza stagionale incoerente o fuori competizione.");
    bySeason.set(s.seasonId, s);
  }
  const active = [];
  for (const m of e.memberships) {
    const s = bySeason.get(m.seasonId);
    if (m.competitionId !== e.competitionId || m.playerId !== e.playerId ||
        !s?.hasReferences || !nonempty(m.teamId) || !nonempty(m.teamName) ||
        !s.teams.some(t => t.teamId === m.teamId) ||
        !["regularSeason", "finalStage"].includes(m.phase) ||
        typeof m.teamActive !== "boolean" || typeof m.rosterActive !== "boolean")
      return review("Tesseramento incoerente o fuori competizione.");
    if (m.rosterActive && m.teamActive && (s.state === "active" || s.state === "draft"))
      active.push(m);
  }
  for (const a of e.recognitions) {
    if (a.competitionId !== e.competitionId || a.playerId !== e.playerId ||
        !nonempty(a.seasonId) || !nonempty(a.seasonLabel) || !nonempty(a.label) ||
        !["match", "weekly", "monthly", "seasonal", "historical"].includes(a.source) ||
        !["confirmed", "unresolved"].includes(a.status))
      return review("Riconoscimento da verificare: nessuna eliminazione.");
  }
  const career = e.seasons.filter(s => s.hasReferences);
  const currentParticipation = e.currentSeasonId !== null && career.some(s => s.seasonId === e.currentSeasonId);
  const priorHistory = career.some(s => s.seasonId !== e.currentSeasonId);
  const totals: CareerStats | null = career.every(s => s.stats !== null)
    ? Object.fromEntries(statsKeys.map(k => [k, career.reduce((sum, s) => sum + s.stats![k], 0)])) as CareerStats
    : null;
  if (!validStats(totals)) return review("Totali carriera non validi.");
  const inspectionWarnings = [
    ...(career.some(s => (s.historicalTeamLabels?.length ?? 0) > 0)
      ? ["Squadre storiche disponibili per nome ma prive di ID verificato."] : []),
    ...(totals === null ? ["Statistiche incomplete: il totale non è disponibile."] : []),
    ...(!e.complete || e.unresolvedReferences.length ? ["Inventario o riferimenti da verificare."] : []),
  ];
  const result = (classification: DeletionClassification, message: string,
    target: IndividualDeletionDecision["target"] = null): IndividualDeletionDecision => ({
    ...base, classification, message, target, career, totals, inspectionWarnings,
    currentParticipation, priorHistory, requiredConfirmation: target ? "ELIMINA" : null
  });
  if (active.length) return result("BLOCKED_ACTIVE_ROSTER",
    name + " è presente nella rosa di " + [...new Set(active.map(m => m.teamName))].join(", ") +
    " e non può essere eliminato. Procedi prima a svincolarlo e poi prova nuovamente.");
  const confirmedAwards = e.recognitions.filter(a => a.status === "confirmed");
  if (confirmedAwards.length) return result("BLOCKED_AWARD",
    name + " ha ricevuto: " + confirmedAwards.map(a => a.label + " (" + a.seasonLabel + ")").join("; ") +
    ". Non può essere eliminato.");
  // Negative safety checks cannot be hidden behind a missing statistic.
  // Conversely, absence of a protection requires complete, trusted evidence.
  if (!e.complete || e.unresolvedReferences.length)
    return result("REVIEW", "Inventario incompleto o riferimenti da verificare.");
  if (e.recognitions.some(a => a.status === "unresolved"))
    return result("REVIEW", "Riconoscimento da verificare: nessuna eliminazione.");
  if (e.currentSeasonId === null) {
    if (e.noCurrentSeasonVerified !== true || e.seasons.some(s => s.state === "active" ||
        (s.hasReferences && s.state !== "completed")))
      return result("REVIEW", "Assenza di stagione corrente non confermata.");
    if (mode === "season")
      return result("NO_CURRENT_PARTICIPATION", "Nessuna stagione corrente nella competizione.");
    if (totals === null) return result("REVIEW", "Statistiche carriera da riconciliare.");
    return result(priorHistory ? "B3" : "B1", "Eliminazione definitiva nella sola competizione selezionata.",
      "competitionProfile");
  }
  if (!nonempty(e.currentSeasonId) || e.noCurrentSeasonVerified === true ||
      bySeason.get(e.currentSeasonId)?.state !== "active")
    return result("REVIEW", "Stagione corrente non confermata.");
  if (e.seasons.some(s => s.seasonId !== e.currentSeasonId && (s.state === "active" ||
      (s.hasReferences && s.state !== "completed"))))
    return result("REVIEW", "Riferimenti o altra stagione attiva da verificare.");
  if (totals === null) return result("REVIEW", "Statistiche carriera da riconciliare.");
  if (mode === "definitive" && currentParticipation)
    return result("BLOCKED_CURRENT_SEASON", "Prima rimuovere i dati della stagione corrente.");
  if (!priorHistory) return result("B1", "Eliminazione del profilo nella sola competizione selezionata.",
    "competitionProfile");
  if (mode === "definitive") return result("B3", "Eliminazione definitiva nella sola competizione selezionata.",
    "competitionProfile");
  if (currentParticipation) return result("B2", "Rimozione della stagione corrente; storico conservato.",
    "currentSeason");
  return result("NO_CURRENT_PARTICIPATION", "Nessun dato della stagione corrente da rimuovere.");
}

/** Exact confirmation is a UX check only; it is not authorization. */
export function matchesIndividualDeletionConfirmation(
  decision: IndividualDeletionDecision, entered: string, mode: DeletionMode
): boolean {
  return decision.mode === mode && decision.target !== null &&
    ["B1", "B2", "B3"].includes(decision.classification) &&
    decision.requiredConfirmation === "ELIMINA" && entered === "ELIMINA";
}
