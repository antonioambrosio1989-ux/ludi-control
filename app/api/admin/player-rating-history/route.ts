import { NextRequest, NextResponse } from "next/server";
import { requireAdminApi } from "@/src/lib/requireAdminApi";
import { adminDb } from "@/src/lib/firebaseAdmin";
import { getPublicSeasonData } from "@/src/server/public/PublicSeasonSummaryServer";
import { usesSeason202627Rating } from "@/src/services/rating/LudiRatingPolicy";
import { createSeasonRatingContext } from "@/src/services/rating/LudiSeasonRatingContext";
import { buildRatingTimeline, type TimelineAward } from "@/src/services/rating/LudiRatingTimeline";
import { calculateFirebasePlayerStats } from "@/src/services/stats/FirebasePlayerStatsCalculator";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const noCache = { "Cache-Control": "private, no-store" };
const respond = (body: object, status = 200) => NextResponse.json(body, { status, headers: noCache });

export async function GET(request: NextRequest) {
  try {
    await requireAdminApi(request, true);
    const seasonId = request.nextUrl.searchParams.get("seasonId") ?? "";
    const playerId = request.nextUrl.searchParams.get("playerId") ?? "";
    if (!usesSeason202627Rating(seasonId) || !playerId || playerId.includes("/") || playerId.length > 200)
      return respond({ error: "Selezione non valida" }, 400);
    const [player, seasonRoster, awardsSnapshot, data] = await Promise.all([
      adminDb.collection("players").doc(playerId).get(),
      adminDb.collection("seasonPlayers").where("seasonId", "==", seasonId).where("playerId", "==", playerId).get(),
      adminDb.collection("matchweekAwards").where("seasonId", "==", seasonId).get(),
      getPublicSeasonData(seasonId),
    ]);
    if (!player.exists || player.data()?.competitionId !== data.competitionId)
      return respond({ error: "Giocatore non trovato nella competizione" }, 404);
    if (seasonRoster.empty) return respond({ notRegistered: true });
    if (seasonRoster.size !== 1) return respond({ error: "Anagrafica stagionale non univoca" }, 409);
    const roster = seasonRoster.docs[0].data();
    const rosterHistory = roster.transferHistory as { effectiveDate: string; fromTeamId: string; toTeamId: string }[] | undefined;
    const awards = awardsSnapshot.docs.map(d => ({ ...d.data(), id: d.id }) as TimelineAward);
    const ratingContext = createSeasonRatingContext(seasonId, awards);
    const calculated = calculateFirebasePlayerStats({
      playerId, ratingContext, matches: data.matches, reports: data.publishedReports,
      finalStageMatches: data.finalStageMatches, finalStageReports: data.finalStageReports,
      teams: data.teams, role: roster.role,
      seasonPlayers: [{ playerId, teamId: String(roster.teamId), initialTeamId: roster.initialTeamId, transferHistory: rosterHistory }],
    });
    const baseRating = player.data()?.baseRating;
    return respond({ timeline: buildRatingTimeline({
      seasonId, playerId, baseRating: typeof baseRating === "number" ? baseRating : undefined,
      history: calculated.history, matches: data.matches, finalStageMatches: data.finalStageMatches,
      awards, expectedMatchVariation: calculated.stats.ratingVariation,
    }) });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message === "UNAUTHORIZED") return respond({ error: "Accesso richiesto" }, 401);
    if (message === "FORBIDDEN") return respond({ error: "Accesso negato" }, 403);
    console.error("[player-rating-history]", error);
    return respond({ error: "Storico rating non disponibile: verificare i dati della stagione." }, 500);
  }
}
