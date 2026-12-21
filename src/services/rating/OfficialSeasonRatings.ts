import { usesSeason202627Rating, type PotwRatingPublication } from "./LudiRatingPolicy";
import { createSeasonRatingContext } from "./LudiSeasonRatingContext";
import { buildPlayerRatings, type RatedPlayer } from "./RatingPlayerBuilder";
import { calculateFirebasePlayerStats } from "../stats/FirebasePlayerStatsCalculator";
import { isTemporaryMatchPlayerId } from "../match/TemporaryMatchPlayer";
import type { PlayerSeasonStatistics } from "@/src/capabilities/analytics";
import type { SeasonPlayer } from "@/src/types/SeasonPlayer";
import type { PlayerProfile } from "@/src/types/PlayerProfile";
import type { Match } from "@/src/types/Match";
import type { FinalStageMatch } from "@/src/types/FinalStageMatch";
import type { Team } from "@/src/types/Team";
import type { CloudMatchReport } from "@/src/services/match/FirebaseMatchReportRepository";
import type { CloudFinalStageMatchReport } from "@/src/services/final-stage/FirebaseFinalStageMatchReportRepository";

export type OfficialSeasonRatingInput = {
  seasonId: string;
  seasonPlayers: SeasonPlayer[];
  players: PlayerProfile[];
  matches: Match[];
  reports: CloudMatchReport[];
  finalStageMatches: FinalStageMatch[];
  finalStageReports: CloudFinalStageMatchReport[];
  teams: Team[];
  publications: readonly PotwRatingPublication[];
};

/** Receives a complete season snapshot after the official sporting/withdrawal
 * filter. Only confirmed published awards and published actual performances.
 * Do not use this engine to rewrite historical or persisted game snapshots.
 */
export function buildOfficialSeasonRatings(input: OfficialSeasonRatingInput): RatedPlayer[] {
  if (!usesSeason202627Rating(input.seasonId)) throw new Error("Unsupported official rating season");
  const profiles = new Map(input.players.map(player => [String(player.id), player]));
  const roster = input.seasonPlayers.filter(entry =>
    entry.seasonId === input.seasonId && profiles.has(String(entry.playerId)) &&
    !isTemporaryMatchPlayerId(String(entry.playerId)));
  const seen = new Set<string>();
  for (const entry of roster) {
    const id = String(entry.playerId);
    if (seen.has(id)) throw new Error("Duplicate official rating roster");
    seen.add(id);
  }
  const matches = input.matches.filter(m => m.seasonId === input.seasonId && m.published === true);
  const finals = input.finalStageMatches.filter(m => m.seasonId === input.seasonId && m.published === true);
  const uniqueReports = <T extends { matchId: string; status: string }>(
    reports: T[], fixtures: readonly { id: string; status: string }[],
  ): T[] => {
    const ids = new Map(fixtures.map(m => [String(m.id), m]));
    if (ids.size !== fixtures.length) throw new Error("Duplicate official rating fixtures");
    const seenReports = new Set<string>();
    return reports.filter(report => {
      const match = ids.get(String(report.matchId));
      if (report.status !== "published" || !match) return false;
      if (seenReports.has(String(report.matchId))) throw new Error("Duplicate official rating reports");
      seenReports.add(String(report.matchId));
      return true;
    });
  };
  const reports = uniqueReports(input.reports, matches);
  const finalStageReports = uniqueReports(input.finalStageReports, finals);
  const context = createSeasonRatingContext(input.seasonId, input.publications);
  const statistics: PlayerSeasonStatistics[] = roster.map(entry => {
    const playerId = String(entry.playerId);
    const { stats } = calculateFirebasePlayerStats({
      playerId, ratingContext: context, seasonPlayers: roster, role: entry.role,
      matches, reports, finalStageMatches: finals,
      finalStageReports, teams: input.teams,
    });
    return { playerId, teamId: String(entry.teamId), appearances: stats.appearances,
      goals: stats.goals, assists: stats.assists, mvp: stats.mvp, averageRating: stats.averageVote ?? 0,
      yellowCards: stats.yellowCards, redCards: stats.redCards, cleanSheetCount: stats.cleanSheets,
      goalsConceded: 0, ratingVariation: stats.ratingVariation };
  });
  return buildPlayerRatings({
    ratingContext: context, statistics,
    seasonPlayers: roster.map(entry => ({ ...entry, baseRating: profiles.get(String(entry.playerId))?.baseRating })),
  });
}
