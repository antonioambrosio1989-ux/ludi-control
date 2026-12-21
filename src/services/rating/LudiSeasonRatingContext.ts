import {
  calculateSeasonMatchRatingDelta,
  collectSeasonPotwRatingBonuses,
  usesSeason202627Rating,
  type PotwRatingPublication,
} from "./LudiRatingPolicy";

/** Supply one full current award snapshot for the selected season.
 * The same context must be used for all match calculations and rating building.
 * No context = legacy behavior, until every live caller is connected.
 */
export type SeasonRatingContext = Readonly<{
  seasonId: string;
  potwBonuses: ReadonlyMap<string, number>;
}>;

export function createSeasonRatingContext(
  seasonId: string,
  publications: readonly PotwRatingPublication[],
): SeasonRatingContext {
  return { seasonId, potwBonuses: collectSeasonPotwRatingBonuses(seasonId, publications) };
}

export function assertRatingSeason(
  context: SeasonRatingContext | undefined,
  seasonId: string,
): void {
  if (context && context.seasonId !== seasonId) {
    throw new Error("Rating context does not match the season");
  }
}

export function calculateContextMatchRatingDelta({
  context, seasonId, vote, isMvp, walkover = false,
}: {
  context?: SeasonRatingContext;
  seasonId: string;
  vote?: number;
  isMvp: boolean;
  walkover?: boolean;
}): number {
  assertRatingSeason(context, seasonId);
  if (context && usesSeason202627Rating(context.seasonId) && walkover) return 0;
  return calculateSeasonMatchRatingDelta({
    seasonId: context?.seasonId ?? "",
    vote,
    isMvp,
  });
}

/** Only at the final builder: never add this to every report or to match stats.
 * With no context, returns exactly the legacy supplied variation.
 */
export function includeSeasonPotwBonus(
  context: SeasonRatingContext | undefined,
  playerId: string,
  matchVariation: number,
): number {
  if (!context || !usesSeason202627Rating(context.seasonId)) return matchVariation;
  return (Number.isFinite(matchVariation) ? matchVariation : 0) +
    (context.potwBonuses.get(playerId) ?? 0);
}
