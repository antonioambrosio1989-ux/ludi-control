/**
 * Rating 2026/27. Pure policy: no I/O, no persisted mutations.
 * Keep historical and unknown seasons on the legacy policy.
 * The season repository generates `competitionId_YYYY-YY` IDs.
 */
const RATING_2026_27_SEASONS = new Set([
  "premier-league_2026-27",
  "championship_2026-27",
  "league-one_2026-27",
]);

export function usesSeason202627Rating(seasonId: string): boolean {
  return RATING_2026_27_SEASONS.has(seasonId);
}

/** New scale uses only valid, actual half-point marks from 4 to 10. */
const VOTE_DELTAS = new Map<number, number>([
  [4, -2], [4.5, -1], [5, -0.5], [5.5, -0.25], [6, 0],
  [6.5, 0.25], [7, 0.5], [7.5, 0.75], [8, 1],
  [8.5, 1.25], [9, 1.5], [9.5, 1.75], [10, 2],
]);

function legacyMatchDelta(vote: number | undefined, isMvp: boolean): number {
  const bonus = isMvp ? 1 : 0;
  if (vote === undefined || !Number.isFinite(vote)) return bonus;
  if (vote >= 9) return bonus + 1;
  if (vote >= 8) return bonus + 0.75;
  if (vote >= 7) return bonus + 0.5;
  if (vote === 6.5) return bonus + 0.25;
  if (vote === 5.5) return bonus - 0.25;
  if (vote === 5) return bonus - 0.5;
  if (vote === 4.5) return bonus - 0.75;
  if (vote <= 4) return bonus - 1;
  return bonus;
}

export function calculateSeasonMatchRatingDelta(input: {
  seasonId: string;
  /** Pass the actual rated vote, never a political/administrative vote. */
  vote?: number;
  isMvp: boolean;
}): number {
  if (!usesSeason202627Rating(input.seasonId)) {
    return legacyMatchDelta(input.vote, input.isMvp);
  }
  return input.vote === undefined ? 0 : (VOTE_DELTAS.get(input.vote) ?? 0);
}

/** Fields from the canonical matchweek award publication, not from match MVPs. */
export type PotwRatingPublication = Readonly<{
  id: string;
  seasonId: string;
  matchweek: number;
  status: string;
  confirmedMvpPlayerId?: string;
  playerOfTheWeekConfirmed?: boolean;
  ludiWeekPublished?: boolean;
}>;

/**
 * Count exactly one bonus per officially published Ludi Week in the same season.
 * Uses the award identity (season + matchweek), not the source match IDs/dates.
 * A caller must supply a complete current snapshot, not an incremental event log.
 * Conflicting qualified winners for one award are rejected rather than guessed.
 */
export function collectSeasonPotwRatingBonuses(
  seasonId: string,
  publications: readonly PotwRatingPublication[],
): ReadonlyMap<string, number> {
  const bonuses = new Map<string, number>();
  if (!usesSeason202627Rating(seasonId)) return bonuses;

  const winnerByWeek = new Map<number, string>();
  for (const award of publications) {
    if (
      award.seasonId !== seasonId ||
      award.status !== "published" ||
      award.playerOfTheWeekConfirmed !== true ||
      award.ludiWeekPublished !== true ||
      !Number.isSafeInteger(award.matchweek) || award.matchweek <= 0 ||
      typeof award.confirmedMvpPlayerId !== "string" ||
      award.confirmedMvpPlayerId.trim() === "" ||
      award.confirmedMvpPlayerId !== award.confirmedMvpPlayerId.trim()
    ) continue;

    const winner = award.confirmedMvpPlayerId;
    const previous = winnerByWeek.get(award.matchweek);
    if (previous !== undefined && previous !== winner) {
      throw new Error("Conflicting published POTW winners for the same season and matchweek");
    }
    winnerByWeek.set(award.matchweek, winner);
  }

  for (const winner of winnerByWeek.values()) {
    bonuses.set(winner, (bonuses.get(winner) ?? 0) + 1);
  }
  return bonuses;
}
