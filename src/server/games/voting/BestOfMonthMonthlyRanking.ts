import "server-only";
import { adminDb } from "@/src/lib/firebaseAdmin";
import type { GamesVotingPoll } from "@/src/types/GamesVoting";
import { calculateMonthlySuggestions, type MonthlySuggestion } from "@/src/services/games/voting/BestOfMonthMonthlySelection";

export type { MonthlySuggestion } from "@/src/services/games/voting/BestOfMonthMonthlySelection";

export async function listBestOfMonthMonthlySuggestions(poll: GamesVotingPoll, month: string): Promise<MonthlySuggestion[]> {
  if (poll.type !== "best_of_the_month" || !poll.seasonId || !poll.competitionId) throw new Error("VOTING_NOT_FOUND");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error("INVALID_MONTH");
  const [matchesResult, reportsResult, membersResult, playersResult, teamsResult] = await Promise.all([
    adminDb.collection("matches").where("seasonId", "==", poll.seasonId).get(),
    adminDb.collection("matchReports").where("status", "==", "published").get(),
    adminDb.collection("seasonPlayers").where("seasonId", "==", poll.seasonId).get(),
    adminDb.collection("players").get(), adminDb.collection("teams").get(),
  ]);
  const rows = (snapshot: typeof matchesResult) => snapshot.docs.map(d => ({ id: d.id, data: d.data() }));
  return calculateMonthlySuggestions({
    seasonId: poll.seasonId, competitionId: poll.competitionId, month,
    matches: rows(matchesResult), reports: rows(reportsResult),
    members: rows(membersResult), players: rows(playersResult), teams: rows(teamsResult),
  });
}
