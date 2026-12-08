import { describe, expect, it } from "vitest";
import { goalOfTheWeekScorerIds, parseGoalOfTheWeek, sameGoalOfTheWeek } from "./GoalOfTheWeek";
import { collectMatchweekAwardMergeableIds } from "./MatchweekAwardsPlayerMergeGuard";

const match = { id: "m1", seasonId: "s1", matchweek: 10, status: "played", published: true, homeTeamId: "a", awayTeamId: "b" };
const report = { matchId: "m1", status: "published", seasonId: "s1", data: { matchId: "m1", goals: [
  { type: "action", teamId: "a", scorerPlayerId: "p1" },
  { type: "penalty", teamId: "a", scorerPlayerId: "p1" },
  { type: "ownGoal", teamId: "b", scorerPlayerId: "p2" },
  { type: "action", teamId: "c", scorerPlayerId: "p3" },
  { type: "freeKick", teamId: "b", scorerPlayerId: "p4" },
] } };
describe("GOTW", () => {
  it("includes only actual scorers once", () => expect(goalOfTheWeekScorerIds(match, report, "s1", 10)).toEqual(["p1", "p4"]));
  it.each(["walkover", "cancelled", "scheduled", "postponed"])("excludes %s", status => expect(goalOfTheWeekScorerIds({ ...match, status }, report, "s1", 10)).toEqual([]));
  it("rejects other weeks/seasons", () => { expect(goalOfTheWeekScorerIds(match, report, "s1", 11)).toEqual([]); expect(goalOfTheWeekScorerIds(match, report, "s2", 10)).toEqual([]); });
  it("rejects unpublished and mismatched reports", () => { expect(goalOfTheWeekScorerIds(match, { ...report, status: "draft" }, "s1", 10)).toEqual([]); expect(goalOfTheWeekScorerIds(match, { ...report, matchId: "m2" }, "s1", 10)).toEqual([]); });
  it("validates selection and explicit revocation", () => { expect(parseGoalOfTheWeek(null)).toBeNull(); expect(parseGoalOfTheWeek({ matchId: "m1", playerId: "p1" })).toEqual({ matchId: "m1", playerId: "p1" }); expect(() => parseGoalOfTheWeek({ matchId: "../m1", playerId: "p1" })).toThrow(); expect(() => parseGoalOfTheWeek(undefined)).toThrow(); });
  it("compares expected selection and guards GOTW identity", () => { const selection = { matchId: "m1", playerId: "p1" }; expect(sameGoalOfTheWeek(selection, { ...selection })).toBe(true); expect(sameGoalOfTheWeek(selection, null)).toBe(false); expect(collectMatchweekAwardMergeableIds({ goalOfTheWeek: selection })).toEqual(["p1"]); });
});
