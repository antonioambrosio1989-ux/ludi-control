import type { StandingRow } from "../standings/StandingsCalculator";
import type { OfficialPenaltyStandings } from "../standings/OfficialPenaltyStandings";
import type { Match } from "../../types/Match";

/** A configured season may only close with the complete verified sporting table,
 * including actual recoveries, excluding bye and voided withdrawal fixtures. */
export function selectClosureStandings(
  official: OfficialPenaltyStandings | null,
  registeredIds: readonly string[],
  legacy: () => StandingRow[],
): StandingRow[] {
  if (official === null) return legacy();
  const rounds = official.roundsPerPair;
  const { rows, history } = official;
  const ids = new Set(registeredIds);
  if ((rounds !== 1 && rounds !== 2) || ids.size !== registeredIds.length || rows.length < 2 ||
      rows.some(row => !ids.has(row.teamId))) throw Error("Squadre o formato chiusura non verificabili.");
  const expected = (rows.length - 1) * rounds;
  const finalHistory = history?.[history.length - 1]?.rows;
  if (!finalHistory || JSON.stringify(rows) !== JSON.stringify(finalHistory) ||
      rows.some(row => row.played !== expected)) {
    throw Error("Non puoi chiudere la Regular Season: calendario effettivo non completo o risultati non definitivi.");
  }
  return rows;
}

/** Never silently promote a different team or reuse a now-invalid playoff. */
export function assertPenaltyTitleEligibility(
  official: OfficialPenaltyStandings | null,
  standings: readonly StandingRow[],
  candidates: readonly string[] | undefined,
  registrations: readonly {teamId:string;status?:string}[],
  playoffs: readonly Pick<Match,"homeTeamId"|"awayTeamId">[],
): void {
  if (official === null) return;
  const entitled = candidates ?? [standings[0]?.teamId];
  const eligible = official.eligibleTeamIds;
  if (!eligible || eligible.some(id => !registrations.some(r => r.teamId === id && r.status === "active")) ||
      entitled.some(id => !id || !eligible.includes(id) || !registrations.some(r => r.teamId === id && r.status === "active"))) {
    throw Error("Squadra avente diritto non attiva: verificare la situazione prima della chiusura.");
  }
  if (playoffs.length > 1 || (playoffs.length === 1 && (!candidates ||
      new Set([String(playoffs[0].homeTeamId),String(playoffs[0].awayTeamId)]).size !== 2 ||
      !candidates.every(id => [String(playoffs[0].homeTeamId),String(playoffs[0].awayTeamId)].includes(id))))) {
    throw Error("Spareggio esistente non coerente con la classifica netta: verificare prima della chiusura.");
  }
}

/** Additional freshness check before the existing (non-atomic) closure writes. */
export async function assertClosureProjectionUnchanged(
  previous: OfficialPenaltyStandings | null,
  reload: () => Promise<OfficialPenaltyStandings | null>,
): Promise<void> {
  const current = await reload();
  if (JSON.stringify(previous) !== JSON.stringify(current)) {
    throw Error("Classifica ufficiale cambiata: ripetere la preparazione della chiusura.");
  }
}

export function getTitlePlayoffCandidateTeamIds(
  standings:
    StandingRow[],
):
  | [
      string,
      string,
    ]
  | undefined {
  const firstStanding =
    standings[0];

  if (
    !firstStanding
  ) {
    throw new Error(
      "Impossibile determinare la squadra campione della Regular Season.",
    );
  }

  const topPoints =
    firstStanding.points;

  const teamsTiedForFirst =
    standings.filter(
      (
        standing,
      ) =>
        standing.points ===
        topPoints,
    );

  /*
   * Nessuno spareggio.
   */

  if (
    teamsTiedForFirst.length <
    2
  ) {
    return undefined;
  }

  /*
   * ========================================================
   * DUE SQUADRE
   * ========================================================
   */

  if (
    teamsTiedForFirst.length ===
    2
  ) {
    return [
      String(
        teamsTiedForFirst[0]
          .teamId,
      ),

      String(
        teamsTiedForFirst[1]
          .teamId,
      ),
    ];
  }

  /*
   * ========================================================
   * TRE O PIÙ SQUADRE
   * ========================================================
   */

  const playoffCandidates =
    [
      ...teamsTiedForFirst,
    ].sort(
      (
        first,
        second,
      ) =>
        second.goalDifference -
        first.goalDifference,
    );

  const firstCandidate =
    playoffCandidates[0];

  const secondCandidate =
    playoffCandidates[1];

  const thirdCandidate =
    playoffCandidates[2];

  if (
    !firstCandidate ||
    !secondCandidate
  ) {
    throw new Error(
      "Impossibile determinare le squadre ammesse allo spareggio.",
    );
  }

  /*
   * Il regolamento usa la differenza reti
   * per individuare le prime due.
   *
   * Se il confine tra seconda e terza
   * non è univoco, non scegliamo
   * arbitrariamente.
   */

  if (
    thirdCandidate &&
    secondCandidate
      .goalDifference ===
      thirdCandidate
        .goalDifference
  ) {
    throw new Error(
      "Tre o più squadre sono a pari punti al primo posto e la differenza reti non determina in modo univoco le due squadre ammesse allo spareggio. È necessario risolvere manualmente la situazione prima della chiusura.",
    );
  }

  return [
    String(
      firstCandidate.teamId,
    ),

    String(
      secondCandidate.teamId,
    ),
  ];
}
