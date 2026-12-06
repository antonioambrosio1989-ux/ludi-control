import { describe, expect, it } from "vitest";
import { optimizeLudiSchedule, LUDI_BYE_TEAM_ID, type OptimizedCalendar } from "../src/services/calendar/LudiScheduleOptimizer";

const weekStart = "2026-12-07";
const targetMatchweek = 11;
const pairKey = (a: string, b: string) => [a, b].sort().join("|");
const played = (a: string, b: string) => ({
  status: "played", matchweek: 1, homeTeamId: a, awayTeamId: b,
  date: "2026-09-07", time: "20:30",
});
function assertComplete(result: OptimizedCalendar, teams: string[]) {
  expect(result.missingFixturePlan.complete).toBe(true);
  expect(result.missingFixturePlan.unresolvedTeamIds).toEqual([]);
  const all = [...result, ...result.missingFixturePlan.fixtures];
  const participants = all.flatMap(row => [row.homeTeamId, row.awayTeamId])
    .filter(id => id !== LUDI_BYE_TEAM_ID).sort();
  expect(participants).toEqual([...teams].sort());
  expect(all.filter(row => row.awayTeamId !== LUDI_BYE_TEAM_ID)).toHaveLength(Math.floor(teams.length / 2));
  expect(all.filter(row => row.awayTeamId === LUDI_BYE_TEAM_ID)).toHaveLength(teams.length % 2);
}

describe("Matchweek completa prima degli orari", () => {
  it("sacrifica una gara collocabile per evitare due squadre gia incontratesi (14 squadre)", () => {
    const teams = ["LEI", "BRA", "MK", "WIG", "DON", "WYC", "SHW", "BLA", "SOU", "STO", "WIM", "REA", "NOT", "OXF"];
    const slots = ["0|20:30", "0|21:30", "0|22:30", "2|20:30", "2|21:30", "3|21:30"];
    const availability = Object.fromEntries(teams.map((team, i) => [team, i < 12 ? [slots[Math.floor(i / 2)]] : []]));
    const input = { teamIds: teams, availability, matches: [played("NOT", "OXF")], weekStart, targetMatchweek, salt: 1 };
    const result = optimizeLudiSchedule(input);
    assertComplete(result, teams);
    expect(result.searchTruncated).toBe(false);
    expect(result).toHaveLength(5);
    expect(result.missingFixturePlan.fixtures).toHaveLength(2);
    const all = [...result, ...result.missingFixturePlan.fixtures];
    expect(all.some(row => pairKey(row.homeTeamId, row.awayTeamId) === "NOT|OXF")).toBe(false);
    expect(new Set(result.map(row => `${row.date}|${row.time}`)).size).toBe(5);
    for (const row of result) {
      const day = Math.round((Date.parse(row.date) - Date.parse(weekStart)) / 86400000);
      expect(availability[row.homeTeamId]).toContain(`${day}|${row.time}`);
      expect(availability[row.awayTeamId]).toContain(`${day}|${row.time}`);
    }
    const alternative = optimizeLudiSchedule({ ...input, excludedSignatures: [result.signature!] });
    assertComplete(alternative, teams);
    expect(alternative.signature).not.toBe(result.signature);
    expect(alternative.length).toBeLessThanOrEqual(result.length);
  });

  it("rigenera incroci distinti in ordine decrescente senza ripetizioni, anche tutti in rosso", () => {
    const teams = ["A", "B", "C", "D"];
    const input = { teamIds: teams, availability: { A: ["0|20:30"], B: ["0|20:30"], C: ["0|21:30"], D: ["0|21:30"] }, matches: [], weekStart, targetMatchweek, salt: 1 };
    const signatures: string[] = [];
    const counts: number[] = [];
    for (let i = 0; i < 3; i++) {
      const result = optimizeLudiSchedule({ ...input, excludedSignatures: signatures });
      assertComplete(result, teams);
      expect(result.signature).not.toBeNull();
      expect(signatures).not.toContain(result.signature);
      signatures.push(result.signature!);
      counts.push(result.length);
    }
    expect(counts).toEqual([2, 0, 0]);
    const exhausted = optimizeLudiSchedule({ ...input, excludedSignatures: signatures });
    expect(exhausted.signature).toBeNull();
    expect(exhausted.alternativesExhausted).toBe(true);
    expect(exhausted.searchTruncated).toBe(false);
  });

  it("non presenta una giornata parziale se nessun abbinamento completo e consentito", () => {
    const result = optimizeLudiSchedule({ teamIds: ["A", "B", "C", "D"], availability: { A: ["0|20:30"], B: ["0|20:30"] }, matches: [played("C", "A"), played("C", "B"), played("C", "D")], weekStart, targetMatchweek, salt: 1 });
    expect(result.signature).toBeNull();
    expect(result.missingFixturePlan.complete).toBe(false);
    expect(result.alternativesExhausted).toBe(false);
    expect(result.searchTruncated).toBe(false);
    expect(result).toHaveLength(0);
  });

  it("con numero dispari assegna il riposo solo a una squadra idonea anche senza orari", () => {
    const teams = ["A", "B", "C", "D", "E"];
    const history = [{ ...played("E", LUDI_BYE_TEAM_ID), status: "cancelled", time: "00:00" }];
    const result = optimizeLudiSchedule({ teamIds: teams, availability: {}, matches: history, weekStart, targetMatchweek, salt: 1 });
    assertComplete(result, teams);
    expect(result).toHaveLength(1);
    expect(result[0].awayTeamId).toBe(LUDI_BYE_TEAM_ID);
    expect(result[0].homeTeamId).not.toBe("E");
    expect(result.missingFixturePlan.fixtures).toHaveLength(2);
  });

  it("assegna gli slot liberi senza duplicarli, lasciando in rosso la gara in conflitto", () => {
    const teams = ["A", "B", "C", "D"];
    const result = optimizeLudiSchedule({ teamIds: teams,
      availability: Object.fromEntries(teams.map(t => [t, ["0|20:30", "0|21:30"]])),
      matches: [{ ...played("X", "Y"), status: "scheduled", date: weekStart }], weekStart, targetMatchweek, salt: 1 });
    assertComplete(result, teams);
    expect(result).toHaveLength(1);
    expect(result[0].time).toBe("21:30");
    expect(result.missingFixturePlan.fixtures).toHaveLength(1);
    expect(result.missingFixturePlan.fixtures[0].commonSlots).toBe(0);
  });
});
