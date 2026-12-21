import { test } from "vitest";
import assert from "node:assert/strict";
import { MatchweekDataBuilder } from "../src/application/matchweek-data/MatchweekDataBuilder";

const matches = ["a","b","out"].map((id, i) => ({ id, matchweek: i === 2 ? 99 : 12, status: "played", homeTeamId: "home", awayTeamId: "away" }));
const reports = matches.map((match, index) => ({
  matchId: match.id, status: "published",
  data: {
    matchId: match.id, status: "played",
    ...(index === 0 ? { homePresentPlayerIds: ["p", "p"] } : {}),
    goals: [{ scorerPlayerId: "p", teamId: "home", type: "action" }],
    performances: { p: { playerId: "p", teamId: "home", status: "rated", vote: index === 0 ? 7 : 9 } },
    mvpPlayerId: "p", homeScore: 1, awayScore: 0,
  },
}));
const input = { matchweek: 12, matches, reports, players: [], teams: [], seasonPlayers: [] } as unknown as Parameters<typeof MatchweekDataBuilder.build>[0];

test("il periodo somma presenze, voti, gol e MVP anche da vecchi tabellini senza duplicare la presenza", () => {
  const result = MatchweekDataBuilder.build({ ...input, countPerMatch: true });
  const p = result.players.find(row => row.playerId === "p");
  assert.ok(p);
  assert.equal(p.appearances, 2);
  assert.equal(p.goals, 2);
  assert.equal(p.voteTotal, 16);
  assert.equal(p.voteCount, 2);
  assert.equal(p.mvp, 2);
});
test("la modalità ordinaria mantiene la compatibilità precedente", () => {
  const p = MatchweekDataBuilder.build(input).players.find(row => row.playerId === "p");
  assert.equal(p?.appearances, 1);
  assert.equal(p?.goals, 2);
});
