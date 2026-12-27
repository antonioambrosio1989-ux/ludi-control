import "server-only";
import { usesSeason202627Rating, type PotwRatingPublication } from "@/src/services/rating/LudiRatingPolicy";
import { buildOfficialSeasonRatings } from "@/src/services/rating/OfficialSeasonRatings";
import type { SeasonPlayer } from "@/src/types/SeasonPlayer";
import { mapPlayer } from "@/src/lib/firestore/mappers/PlayerDocumentMapper";

import { unstable_cache } from "next/cache";
import { adminDb } from "@/src/lib/firebaseAdmin";
import { mapMatch } from "@/src/lib/firestore/mappers/MatchDocumentMapper";
import { getWithdrawalPublishedInputs } from "./WithdrawalPublishedBoundary";
import { getOfficialPenaltyStandings } from "@/src/server/standings/OfficialPenaltyStandingsServer";
import { calculateStandings } from "@/src/services/standings/StandingsCalculator";
import { buildStandingsMovementMap } from "@/src/services/standings/StandingsMovement";
import { calculateFirebasePlayerStats } from "@/src/services/stats/FirebasePlayerStatsCalculator";
import { preservedDisciplineForPlayer } from "@/src/services/withdrawal/WithdrawalPreservedDiscipline";
import type { CloudMatchReport } from "@/src/services/match/FirebaseMatchReportRepository";
import type { CloudFinalStageMatchReport } from "@/src/services/final-stage/FirebaseFinalStageMatchReportRepository";
import type { FinalStageMatch } from "@/src/types/FinalStageMatch";
import type { Team } from "@/src/types/Team";
import type { CompetitionMatch } from "@/src/types/CompetitionMatch";
import type { MatchWizardData } from "@/src/types/MatchWizardData";

// This cache contains only published sporting data. Private collections and users never enter it.
async function loadPublicSeasonData(seasonId: string) {
  const season = await adminDb.collection("seasons").doc(seasonId).get();
  if (!season.exists) throw new Error("SEASON_NOT_FOUND");
  const [regular, reports, finals, finalReports, entries, teamDocs] =
    await Promise.all([
      adminDb
        .collection("matches")
        .where("seasonId", "==", seasonId)
        .where("published", "==", true)
        .get(),
      adminDb
        .collection("matchReports")
        .where("seasonId", "==", seasonId)
        .where("status", "==", "published")
        .get(),
      adminDb
        .collection("finalStageMatches")
        .where("seasonId", "==", seasonId)
        .where("published", "==", true)
        .get(),
      adminDb
        .collection("finalStageMatchReports")
        .where("seasonId", "==", seasonId)
        .where("status", "==", "published")
        .get(),
      season.ref.collection("teamEntries").get(),
      adminDb.collection("teams").get(),
    ]);
  const rawMatches = regular.docs.map((d) => mapMatch(d.id, d.data()));
  const rawPublishedReports = reports.docs.map(
    (d) => d.data() as CloudMatchReport,
  );
  const { matches, reports: publishedReports } = await getWithdrawalPublishedInputs({
    seasonId,
    matches: rawMatches,
    reports: rawPublishedReports,
  });
  const finalStageMatches = finals.docs.map(
    (d) => ({ ...d.data(), id: d.id }) as FinalStageMatch,
  );
  const finalStageReports = finalReports.docs.map(
    (d) => d.data() as CloudFinalStageMatchReport,
  );
  const competitionId = String(season.data()?.competitionId ?? "");
  const teamIds = entries.docs.map((d) => String(d.data().teamId ?? d.id));
  const teams = teamDocs.docs.map((d) => ({
    id: d.id,
    name: String(d.data().name ?? "Squadra"),
    aliasName: d.data().aliasName ?? null,
    logoUrl: d.data().logoUrl ?? null,
    shortName: d.data().shortName ?? null,
  })) as Team[];
  const penaltyStandings = await getOfficialPenaltyStandings(adminDb,seasonId);
  const standings = penaltyStandings?.rows ?? calculateStandings(matches, publishedReports, {
    competitionId,
    teamIds,
  });
  const movement = penaltyStandings?.movement ?? Object.fromEntries(
    buildStandingsMovementMap({
      standings,
      matches,
      reports: publishedReports,
      competitionId,
    }),
  );
  return {
    matches,
    publishedReports,
    originalPublishedReports: rawPublishedReports,
    excludedSportingMatchIds: rawMatches.filter(m => !matches.some(current => current.id === m.id)).map(m => m.id),
    finalStageMatches,
    finalStageReports,
    teams,
    standings,
    movement,
    penaltiesConfigured: penaltyStandings !== null,
    competitionId,
    computedAt: new Date().toISOString(),
  };
}

export async function getFreshBuildXiSportingData(seasonId: string) {
  const { matches, publishedReports, teams, competitionId } = await loadPublicSeasonData(seasonId);
  return { matches, publishedReports, teams, competitionId };
}

export const getPublicSeasonData = unstable_cache(
  loadPublicSeasonData,
  ["public-season-m03d3a"],
  { revalidate: 15 },
);

export async function getPublicSeasonSummary(seasonId: string) {
  const data = await getPublicSeasonData(seasonId);
  const compactReport = (
    report: CloudMatchReport | CloudFinalStageMatchReport | undefined,
    phase: "regularSeason" | "finalStage",
  ) =>
    report
      ? {
          phase,
          matchId: String(report.matchId),
          seasonId,
          status: "published" as const,
          version: report.version,
          data: {
            matchId: String(report.matchId),
            status: report.data.status,
            homeScore: report.data.homeScore,
            awayScore: report.data.awayScore,
            homePresentPlayerIds: [],
            awayPresentPlayerIds: [],
            performances: {},
            goals: [],
          } as MatchWizardData,
        }
      : undefined;
  // Explicit field whitelist: never serialize raw Firestore sporting documents.
  const matches: CompetitionMatch[] = [
    ...data.matches.map((match) => ({
      id: match.id,
      seasonId,
      phase: "regularSeason" as const,
      homeTeamId: String(match.homeTeamId),
      awayTeamId: String(match.awayTeamId),
      date: match.date,
      time: match.time,
      venue: match.venue,
      status: match.status,
      published: true,
      homeScore: match.homeScore,
      awayScore: match.awayScore,
      matchType: match.matchType,
      matchweek: match.matchweek,
      matchweekId: match.matchweekId,
      source: match,
      report: compactReport(
        data.publishedReports.find((r) => String(r.matchId) === match.id),
        "regularSeason",
      ),
    })),
    ...data.finalStageMatches.map((match) => ({
      id: match.id,
      seasonId,
      phase: "finalStage" as const,
      homeTeamId: String(match.homeTeamId),
      awayTeamId: String(match.awayTeamId),
      date: match.date,
      time: match.time,
      venue: match.venue,
      status: match.status,
      published: true,
      homeScore: match.homeScore,
      awayScore: match.awayScore,
      competition: match.competition,
      round: match.round,
      leg: match.leg,
      matchOrder: match.matchOrder,
      source: {
        id: match.id,
        seasonId,
        homeTeamId: match.homeTeamId,
        awayTeamId: match.awayTeamId,
        date: match.date,
        time: match.time,
        venue: match.venue,
        status: match.status,
        published: true,
        competition: match.competition,
        round: match.round,
        leg: match.leg,
        matchOrder: match.matchOrder,
        homeScore: match.homeScore,
        awayScore: match.awayScore,
        extraTimePlayed: match.extraTimePlayed,
        homePenalties: match.homePenalties,
        awayPenalties: match.awayPenalties,
      },
      report: compactReport(
        data.finalStageReports.find((r) => String(r.matchId) === match.id),
        "finalStage",
      ),
    })),
  ];
  return {
    seasonId,
    competitionId: data.competitionId,
    teams: data.teams,
    standings: data.standings,
    movement: data.movement,
    penaltiesConfigured: data.penaltiesConfigured,
    matches,
    computedAt: data.computedAt,
  };
}
export async function getPublicPlayerSummary(
  seasonId: string,
  playerId: string,
) {
  const data = await getPublicSeasonData(seasonId);
  const sporting = calculateFirebasePlayerStats({
    playerId,
    matches: data.matches,
    reports: data.publishedReports,
    teams: data.teams,
    finalStageMatches: data.finalStageMatches,
    finalStageReports: data.finalStageReports,
  }).stats;
  const preserved = preservedDisciplineForPlayer(
    String(playerId),
    data.originalPublishedReports,
    new Set(data.excludedSportingMatchIds),
  );
  const ratingVariation = usesSeason202627Rating(seasonId)
    ? (await cachedOfficialRatings(seasonId)).find(row => row.playerId === String(playerId))?.performanceScore ?? 0
    : sporting.ratingVariation;
  return {
    ...sporting,
    ratingVariation,
    yellowCards: sporting.yellowCards + preserved.yellowCards,
    redCards: sporting.redCards + preserved.redCards,
    directRedCards: sporting.directRedCards + preserved.directRedCards,
    computedAt: data.computedAt,
  };
}


async function loadOfficialRatings(
  seasonId: string,
  data: Awaited<ReturnType<typeof getPublicSeasonData>>,
  roster: SeasonPlayer[],
  profiles: ReturnType<typeof mapPlayer>[],
) {
  const awards = await adminDb.collection("matchweekAwards").where("seasonId", "==", seasonId)
    .where("status", "==", "published").get();
  return buildOfficialSeasonRatings({
    seasonId, seasonPlayers: roster, players: profiles, matches: data.matches,
    reports: data.publishedReports, finalStageMatches: data.finalStageMatches,
    finalStageReports: data.finalStageReports, teams: data.teams,
    publications: awards.docs.map(d => ({ ...d.data(), id: d.id }) as PotwRatingPublication),
  });
}


// Build XI freezes the result on publication. Never freeze a cached rating.
async function loadFreshOfficialSeasonRatings(seasonId: string) {
  if (!usesSeason202627Rating(seasonId)) throw new Error("RATING_SEASON_UNSUPPORTED");
  const [data, roster, players] = await Promise.all([
    loadPublicSeasonData(seasonId),
    adminDb.collection("seasonPlayers").where("seasonId", "==", seasonId).get(),
    adminDb.collection("players").get(),
  ]);
  return loadOfficialRatings(seasonId, data,
    roster.docs.map(d => ({ ...d.data(), id: d.id }) as SeasonPlayer),
    players.docs.map(d => mapPlayer(d)));
}

export function getFreshOfficialSeasonRatings(seasonId: string) {
  return loadFreshOfficialSeasonRatings(seasonId);
}

const cachedOfficialRatings = unstable_cache(
  async (seasonId: string) => {
    if (!usesSeason202627Rating(seasonId)) throw new Error("RATING_SEASON_UNSUPPORTED");
    const [data, roster, players] = await Promise.all([
      getPublicSeasonData(seasonId),
      adminDb.collection("seasonPlayers").where("seasonId", "==", seasonId).get(),
      adminDb.collection("players").get(),
    ]);
    return loadOfficialRatings(seasonId, data,
      roster.docs.map(d => ({ ...d.data(), id: d.id }) as SeasonPlayer),
      players.docs.map(d => mapPlayer(d)));
  },
  ["official-season-rating-202627-v1"],
  { revalidate: 15 },
);

export function getOfficialSeasonRatings(seasonId: string) {
  return cachedOfficialRatings(seasonId);
}

export const getPublicMvpSummary = unstable_cache(
  async (seasonId: string) => {
    const { buildMvpEntries } = await import(
      "@/src/application/public-summary/buildMvpEntries"
    );
    const data = await getPublicSeasonData(seasonId);
    const [roster, players] = await Promise.all([
      adminDb
        .collection("seasonPlayers")
        .where("seasonId", "==", seasonId)
        .get(),
      adminDb.collection("players").get(),
    ]);
    const seasonPlayers = roster.docs.map(d => ({ ...d.data(), id: d.id }) as SeasonPlayer);
    const profiles = players.docs.map(d => mapPlayer(d));
    const officialRatings = usesSeason202627Rating(seasonId)
      ? await loadOfficialRatings(seasonId, data, seasonPlayers, profiles) : undefined;
    return buildMvpEntries({
      seasonId,
      seasonPlayers,
      players: profiles,
      officialRatings,
      matches: data.matches,
      reports: data.publishedReports,
      teams: data.teams,
    });
  },
  ["public-mvp-rating-v2"],
  { revalidate: 30 },
);
