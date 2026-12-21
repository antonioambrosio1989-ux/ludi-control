import { awardMatchesForWeek } from "../calendar/CalendarAwardMembership";
import { calculateSeasonMatchRatingDelta, collectSeasonPotwRatingBonuses, usesSeason202627Rating, type PotwRatingPublication } from "./LudiRatingPolicy";
import { calculatePlayerRating } from "./RatingEngine";
import type { FirebasePlayerMatchHistoryItem } from "../stats/FirebasePlayerStatsCalculator";
import type { Match } from "@/src/types/Match";
import type { FinalStageMatch } from "@/src/types/FinalStageMatch";

export type TimelineAward = PotwRatingPublication & { calendarAwardMatchIds?: string[] };
export type RatingTimelineCell = {
  number: number; date: string; matchId: string; label: string;
  phase: "regularSeason" | "finalStage";
  vote?: number; voteDelta: number; potwBonus: number;
  rating?: number; trend: "rising" | "stable" | "falling";
};
export type RatingTimeline = {
  initial?: number; current?: number; variation?: number;
  cells: RatingTimelineCell[]; matchVariation: number; potwBonus: number;
  unattachedBonus: number;
};

/** Reconstruct actual match dates, never use matchweek or a rounded intermediate
 * rating as the accumulative starting value. POTW is assigned retrospectively to
 * the last eligible played match of its award scope; no invented publication date.
 */
export function buildRatingTimeline(input: {
  seasonId: string; playerId: string; baseRating?: number;
  history: readonly FirebasePlayerMatchHistoryItem[];
  matches: readonly Match[]; finalStageMatches: readonly FinalStageMatch[];
  awards: readonly TimelineAward[];
  expectedMatchVariation: number;
}): RatingTimeline {
  if (!usesSeason202627Rating(input.seasonId)) throw new Error("Stagione non supportata");
  const bonus = collectSeasonPotwRatingBonuses(input.seasonId, input.awards).get(input.playerId) ?? 0;
  const byKey = new Map<string, Match | FinalStageMatch>();
  for (const [phase, matches] of [["regularSeason", input.matches], ["finalStage", input.finalStageMatches]] as const) {
    for (const match of matches) {
      if (match.seasonId !== input.seasonId) throw new Error("Partita fuori stagione");
      const key = phase + "|" + match.id;
      if (byKey.has(key)) throw new Error("Partita duplicata");
      byKey.set(key, match);
    }
  }
  const seen = new Set<string>();
  const entries = input.history.filter(h => h.status !== "walkover").map(h => {
    const key = h.phase + "|" + h.matchId;
    const match = byKey.get(key);
    if (!match || seen.has(key)) throw new Error("Storico partita incoerente");
    seen.add(key);
    if (match.status !== "played" && match.status !== "finished") throw new Error("Tabellino e stato gara incoerenti");
    const date = match.date;
    const parsed = new Date(date + "T00:00:00Z");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date)
      throw new Error("Data effettiva gara non valida");
    const time = match.time || "00:00";
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error("Orario gara non valido");
    return { h, date, time, key, voteDelta: calculateSeasonMatchRatingDelta({
      seasonId: input.seasonId, vote: h.status === "rated" ? h.vote : undefined, isMvp: h.isMvp,
    }), potwBonus: 0 };
  }).sort((a,b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time) || a.key.localeCompare(b.key));
  const matchVariation = entries.reduce((sum,e) => sum + e.voteDelta, 0);
  if (matchVariation !== input.expectedMatchVariation) throw new Error("Variazione storico non coincidente con il calcolatore");
  const assignedWeeks = new Set<number>();
  let attached = 0;
  for (const award of input.awards) {
    if (award.confirmedMvpPlayerId !== input.playerId ||
        collectSeasonPotwRatingBonuses(input.seasonId, [award]).get(input.playerId) !== 1 ||
        assignedWeeks.has(award.matchweek)) continue;
    assignedWeeks.add(award.matchweek);
    const ids = new Set(awardMatchesForWeek(input.matches, award.matchweek, award).map(m => String(m.id)));
    const last = [...entries].reverse().find(e => e.h.phase === "regularSeason" && ids.has(e.h.matchId));
    if (last) { last.potwBonus++; attached++; }
  }
  const unattachedBonus = bonus - attached;
  const base = input.baseRating;
  const at = (delta: number) => typeof base === "number" && Number.isFinite(base)
    ? calculatePlayerRating({ playerId: input.playerId, baseRating: base,
        statistics: {playerId: input.playerId, ratingVariation: delta, appearances: 0, averageVote: 0,
          goals: 0, assists: 0, mvp: 0, cleanSheets: 0, yellowCards: 0, redCards: 0} }).currentRating
    : undefined;
  const initial = at(0);
  let previous = initial;
  let cumulative = 0;
  const cells: RatingTimelineCell[] = entries.map((e,i) => {
    cumulative += e.voteDelta + e.potwBonus;
    const rating = at(cumulative);
    const trend = previous !== undefined && rating !== undefined && rating !== previous
      ? (rating > previous ? "rising" : "falling") : "stable";
    previous = rating;
    return { number: i+1, date: e.date, matchId: e.h.matchId, label: e.h.label,
      phase: e.h.phase, vote: e.h.vote, voteDelta: e.voteDelta, potwBonus: e.potwBonus, rating, trend };
  });
  const current = at(matchVariation + bonus);
  return { initial, current, variation: current !== undefined && initial !== undefined ? current - initial : undefined,
    cells, matchVariation, potwBonus: bonus, unattachedBonus };
}
