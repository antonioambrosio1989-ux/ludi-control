import "server-only";
import { adminDb } from "@/src/lib/firebaseAdmin";
import type { GamesVotingPoll } from "@/src/types/GamesVoting";

export type MonthlySuggestion = {
  playerId: string; label: string; teamId: string; teamName: string;
  appearances: number; teamMatches: number; ratedMatches: number; averageVote: number;
};
const obj = (v: unknown): Record<string, unknown> => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
const str = (v: unknown): string => typeof v === "string" ? v.trim() : "";
const ids = (v: unknown): string[] => Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

export async function listBestOfMonthMonthlySuggestions(poll: GamesVotingPoll, month: string): Promise<MonthlySuggestion[]> {
  if (poll.type !== "best_of_the_month" || !poll.seasonId || !poll.competitionId) throw new Error("VOTING_NOT_FOUND");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error("INVALID_MONTH");
  const [matchesResult, reportsResult, membersResult, playersResult, teamsResult] = await Promise.all([
    adminDb.collection("matches").where("seasonId", "==", poll.seasonId).get(),
    adminDb.collection("matchReports").where("status", "==", "published").get(),
    adminDb.collection("seasonPlayers").where("seasonId", "==", poll.seasonId).get(),
    adminDb.collection("players").get(), adminDb.collection("teams").get(),
  ]);
  const matches = new Map<string, Record<string, unknown>>();
  for (const doc of matchesResult.docs) {
    const m = doc.data();
    if (!str(m.date).startsWith(`${month}-`) || m.published === false) continue;
    if (m.matchType && m.matchType !== "regularSeason") continue;
    if (m.competitionId && m.competitionId !== poll.competitionId) continue;
    matches.set(doc.id, m);
  }
  const membership = new Set<string>();
  for (const doc of membersResult.docs) {
    const m = doc.data();
    if (["withdrawn", "inactive", "transferred"].includes(str(m.status))) continue;
    if (str(m.teamId) && str(m.playerId)) membership.add(`${str(m.teamId)}::${str(m.playerId)}`);
  }
  const players = new Map(playersResult.docs.map(d => [d.id, d.data()]));
  const teams = new Map(teamsResult.docs.map(d => [d.id, d.data()]));
  const teamGames = new Map<string, number>();
  const appearances = new Map<string, Set<string>>();
  const votes = new Map<string, { sum: number; count: number }>();
  for (const doc of reportsResult.docs) {
    const rep = doc.data();
    const matchId = str(rep.matchId) || doc.id;
    const match = matches.get(matchId);
    if (!match) continue;
    const data = obj(rep.data);
    if (str(data.status) === "walkover" || str(match.status) === "walkover") continue;
    const home = str(match.homeTeamId), away = str(match.awayTeamId);
    if (!home || !away || home === away) continue;
    for (const teamId of [home, away]) teamGames.set(teamId, (teamGames.get(teamId) ?? 0) + 1);
    const performances = Object.values(obj(data.performances)).map(obj);
    for (const [teamId, present] of [[home, data.homePresentPlayerIds], [away, data.awayPresentPlayerIds]] as const) {
      for (const playerId of new Set(ids(present))) {
        const key = `${teamId}::${playerId}`;
        if (!membership.has(key)) continue;
        const seen = appearances.get(key) ?? new Set<string>();
        seen.add(matchId); appearances.set(key, seen);
        const p = performances.find(p => str(p.playerId) === playerId);
        if (p?.status !== "rated" || typeof p.vote !== "number" || !Number.isFinite(p.vote)) continue;
        const prior = votes.get(key) ?? { sum: 0, count: 0 };
        votes.set(key, { sum: prior.sum + p.vote, count: prior.count + 1 });
      }
    }
  }
  const result: MonthlySuggestion[] = [];
  for (const [key, seen] of appearances) {
    const pos = key.indexOf("::"), teamId = key.slice(0, pos), playerId = key.slice(pos + 2);
    const teamMatches = teamGames.get(teamId) ?? 0, rated = votes.get(key);
    if (!teamMatches || seen.size < Math.ceil(teamMatches / 2) || !rated?.count) continue;
    const player = players.get(playerId) ?? {}, team = teams.get(teamId) ?? {};
    const label = `${str(player.firstName)} ${str(player.lastName)}`.trim();
    if (!label) continue;
    result.push({ playerId, label, teamId, teamName: str(team.aliasName) || str(team.name) || teamId,
      appearances: seen.size, teamMatches, ratedMatches: rated.count, averageVote: rated.sum / rated.count });
  }
  result.sort((a,b) => b.averageVote - a.averageVote || b.ratedMatches - a.ratedMatches || b.appearances - a.appearances || a.label.localeCompare(b.label,"it") || a.playerId.localeCompare(b.playerId));
  return result.slice(0,6);
}
