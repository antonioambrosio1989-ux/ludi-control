/** Manual rest registration uses the same canonical technical fixture as the optimizer. */
export const MANUAL_BYE_TEAM_ID = "__ludi_bye__";
export const manualByeDocumentId = (seasonId: string, matchweek: number) =>
  `manual-bye-${seasonId}-mw${matchweek}`;

type Row = Record<string, unknown>;
type Entry = { id: string; data: Row };
type Snapshot = {
  seasonId: string;
  matchweek: number;
  teamId: string;
  season: Row | undefined;
  teamEntries: readonly Entry[];
  registrations: readonly Entry[];
  matches: readonly Entry[];
};
const validId = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(v);
const regular = (row: Row) => row.matchType === undefined || row.matchType === "regularSeason";
const teamIdOf = (entry: Entry) => String(entry.data.teamId || entry.id);

export function manualByeCommandValid(seasonId: unknown, matchweek: unknown, teamId: unknown): boolean {
  return validId(seasonId) && validId(teamId) && teamId !== MANUAL_BYE_TEAM_ID &&
    typeof matchweek === "number" && Number.isSafeInteger(matchweek) && matchweek >= 1 && matchweek <= 100;
}

function assertWritableSeason(season: Row | undefined) {
  if (!season || !["active", "draft"].includes(String(season.status)) || season.regularSeasonClosed === true)
    throw new Error("Stagione non modificabile o regular season chiusa.");
}

export function buildManualBye(input: Snapshot) {
  const { seasonId, matchweek, teamId } = input;
  if (!manualByeCommandValid(seasonId, matchweek, teamId)) throw new Error("Dati del riposo non validi.");
  assertWritableSeason(input.season);
  const withdrawn = new Set<string>();
  for (const entry of input.registrations) {
    if (entry.data.state !== "active") continue;
    if (entry.data.effectsApplied !== true || !validId(entry.data.teamId) || entry.data.seasonId !== seasonId || entry.id !== entry.data.teamId ||
      typeof entry.data.activationCommitId !== "string" || !entry.data.activationCommitId.trim() ||
      !["void_all", "retain_and_walkover"].includes(String(entry.data.policy)))
      throw new Error("Registro ritiri non verificabile.");
    withdrawn.add(entry.data.teamId);
  }
  const active = new Set(input.teamEntries.filter(entry =>
    (entry.data.status ?? "active") === "active" && !withdrawn.has(teamIdOf(entry))
  ).map(teamIdOf));
  if (active.has(MANUAL_BYE_TEAM_ID) || active.size < 3 || active.size % 2 !== 1)
    throw new Error("Il riposo è consentito solo con un numero dispari di squadre attive (almeno tre).");
  if (!active.has(teamId)) throw new Error("Seleziona una squadra attiva della stagione.");
  const week = input.matches.filter(entry => entry.data.seasonId === seasonId && Number(entry.data.matchweek) === matchweek && regular(entry.data));
  if (week.some(({ data }) => String(data.homeTeamId) === MANUAL_BYE_TEAM_ID || String(data.awayTeamId) === MANUAL_BYE_TEAM_ID))
    throw new Error("La Matchweek contiene già un turno di riposo.");
  // Even an archived/cancelled fixture must not be overwritten. Official withdrawal
  // fixtures are handled by a separate read projection, not by manual insertion.
  if (week.some(({ data }) => String(data.homeTeamId) === teamId || String(data.awayTeamId) === teamId))
    throw new Error("La squadra ha già una gara registrata nella Matchweek, anche se annullata o rinviata.");
  const date = week.map(({ data }) => data.date).filter((value): value is string =>
    typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && value !== "0000-00-00").sort()[0] ?? "";
  return {
    seasonId, matchType: "regularSeason" as const, matchweek, matchweekId: `mw${matchweek}`,
    homeTeamId: teamId, awayTeamId: MANUAL_BYE_TEAM_ID,
    date, time: "00:00", venue: "RIPOSO", status: "cancelled" as const,
    published: false, isBye: true, byeSource: "manual",
  };
}

export function assertRemovableManualBye(input: {
  seasonId: string; matchweek: number; teamId: string; season: Row | undefined;
  match: Row | undefined; reportCount: number;
}) {
  const { seasonId, matchweek, teamId, match } = input;
  if (!manualByeCommandValid(seasonId, matchweek, teamId)) throw new Error("Dati del riposo non validi.");
  assertWritableSeason(input.season);
  if (!match || match.seasonId !== seasonId || match.matchweek !== matchweek ||
    match.matchType !== "regularSeason" || match.homeTeamId !== teamId || match.awayTeamId !== MANUAL_BYE_TEAM_ID ||
    match.status !== "cancelled" || match.isBye !== true || match.byeSource !== "manual" || match.published !== false ||
    match.time !== "00:00" || match.venue !== "RIPOSO" || match.homeScore != null || match.awayScore != null || input.reportCount !== 0)
    throw new Error("Riposo manuale non eliminabile: record non conforme o collegato a un tabellino.");
}
