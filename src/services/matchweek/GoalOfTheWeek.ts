import type { GoalOfTheWeekSelection } from "@/src/types/MatchweekAwardsPublication";

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const id = (value: unknown): string => typeof value === "string" || typeof value === "number" ? String(value) : "";
const validId = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{1,180}$/.test(value);

export function parseGoalOfTheWeek(value: unknown): GoalOfTheWeekSelection | null {
  if (value === null) return null;
  const row = record(value);
  if (Object.keys(row).length !== 2 || !validId(row.matchId) || !validId(row.playerId)) throw new Error("INVALID_GOTW");
  return { matchId: row.matchId, playerId: row.playerId };
}

export function sameGoalOfTheWeek(a: GoalOfTheWeekSelection | null, b: GoalOfTheWeekSelection | null): boolean {
  return a === null ? b === null : b !== null && a.matchId === b.matchId && a.playerId === b.playerId;
}

// Only real published regular-season matches and goals attributed to a player.
export function goalOfTheWeekScorerIds(match: unknown, report: unknown, seasonId: string, matchweek: number): string[] {
  const m = record(match), r = record(report), data = record(r.data);
  if (m.seasonId !== seasonId || m.matchweek !== matchweek || m.status !== "played" || m.published !== true ||
      (m.matchType !== undefined && m.matchType !== "regularSeason") ||
      !validId(m.id) || r.matchId !== m.id || (r.seasonId !== undefined && r.seasonId !== seasonId) ||
      r.status !== "published" || data.matchId !== m.id ||
      ["walkover", "cancelled", "postponed"].includes(String(data.status)) || !Array.isArray(data.goals)) return [];
  const home = id(m.homeTeamId), away = id(m.awayTeamId);
  if (!home || !away || home === away || home === "__ludi_bye__" || away === "__ludi_bye__") return [];
  const ids = new Set<string>();
  for (const raw of data.goals) {
    const goal = record(raw);
    if (!["action", "penalty", "freeKick", "freeShot"].includes(String(goal.type))) continue;
    if (id(goal.teamId) !== home && id(goal.teamId) !== away) continue;
    const playerId = id(goal.scorerPlayerId);
    if (validId(playerId)) ids.add(playerId);
  }
  return [...ids];
}
