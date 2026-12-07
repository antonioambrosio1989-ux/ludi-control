import { describe, expect, it } from "vitest";
import { assertRemovableManualBye, buildManualBye, manualByeCommandValid, manualByeDocumentId, MANUAL_BYE_TEAM_ID } from "./LudiManualBye";

const entry = (id: string, data: Record<string, unknown>) => ({ id, data });
const teams = ["A", "B", "C"].map(id => entry(id, { teamId: id, status: "active" }));
const game = (homeTeamId: string, awayTeamId: string, patch: Record<string, unknown> = {}) => entry("game", {
  seasonId: "s1", matchweek: 10, matchType: "regularSeason", homeTeamId, awayTeamId,
  status: "scheduled", published: true, date: "2026-12-01", ...patch,
});
const setup = (patch: Partial<Parameters<typeof buildManualBye>[0]> = {}) => ({
  seasonId: "s1", matchweek: 10, teamId: "C", season: { status: "active" },
  teamEntries: teams, registrations: [], matches: [game("A", "B")], ...patch,
});

describe("riposo manuale", () => {
  it("uses the canonical cancelled technical record, never a published match or score", () => {
    const row = buildManualBye(setup());
    expect(row).toEqual({ seasonId: "s1", matchType: "regularSeason", matchweek: 10, matchweekId: "mw10",
      homeTeamId: "C", awayTeamId: MANUAL_BYE_TEAM_ID, date: "2026-12-01", time: "00:00", venue: "RIPOSO",
      status: "cancelled", published: false, isBye: true, byeSource: "manual" });
    expect(manualByeDocumentId("s1", 10)).toBe("manual-bye-s1-mw10");
  });
  it("allows explicit registration before the fixtures, without a real date or slot", () => {
    expect(buildManualBye(setup({ matches: [] })).date).toBe("");
  });
  it("rejects duplicate technical byes in either position", () => {
    for (const match of [game("B", MANUAL_BYE_TEAM_ID), game(MANUAL_BYE_TEAM_ID, "B")])
      expect(() => buildManualBye(setup({ matches: [match] }))).toThrow(/già un turno/);
  });
  it("rejects a team already present, including postponed and archived fixtures", () => {
    for (const status of ["scheduled", "postponed", "cancelled", "played", "walkover"])
      expect(() => buildManualBye(setup({ matches: [game("A", "C", { status })] }))).toThrow(/già una gara/);
  });
  it("does not mix weeks, seasons or title playoff rows", () => {
    expect(buildManualBye(setup({ matches: [game("A", "C", { matchweek: 9 }), game("A", "C", { seasonId: "s2" }),
      game("A", "C", { matchType: "titlePlayoff" })] })).homeTeamId).toBe("C");
  });
  it("honors official applied withdrawals even when their team entry is still active", () => {
    const teamEntries = [...teams, entry("D", { teamId: "D", status: "active" })];
    const registrations = [entry("D", { seasonId: "s1", teamId: "D", state: "active", effectsApplied: true, policy: "void_all", activationCommitId: "confirmed" })];
    expect(buildManualBye(setup({ teamEntries, registrations })).homeTeamId).toBe("C");
    expect(() => buildManualBye(setup({ teamEntries, registrations, teamId: "D" }))).toThrow(/squadra attiva/);
    expect(() => buildManualBye(setup({ teamEntries, registrations: [entry("D", { ...registrations[0].data, effectsApplied: false })] }))).toThrow(/ritiri/);
  });
  it("rejects even team counts, unknown teams, a closed season and invalid commands", () => {
    expect(() => buildManualBye(setup({ teamEntries: teams.slice(0, 2) }))).toThrow(/dispari/);
    expect(() => buildManualBye(setup({ teamId: "X" }))).toThrow(/squadra attiva/);
    for (const season of [{ status: "completed" }, { status: "active", regularSeasonClosed: true }])
      expect(() => buildManualBye(setup({ season }))).toThrow(/Stagione/);
    for (const week of [0, -1, 101, 2.5, "10"]) expect(manualByeCommandValid("s1", week, "C")).toBe(false);
    expect(manualByeCommandValid("s1", 10, MANUAL_BYE_TEAM_ID)).toBe(false);
  });
  it("removes only a canonical manual record without report, score or published flag", () => {
    const match = buildManualBye(setup());
    const input = { seasonId: "s1", matchweek: 10, teamId: "C", season: { status: "active" }, match, reportCount: 0 };
    expect(() => assertRemovableManualBye(input)).not.toThrow();
    for (const patch of [{ byeSource: "auto" }, { published: true }, { homeScore: 0 }, { status: "scheduled" }, { homeTeamId: "B" }])
      expect(() => assertRemovableManualBye({ ...input, match: { ...match, ...patch } })).toThrow(/non eliminabile/);
    expect(() => assertRemovableManualBye({ ...input, reportCount: 1 })).toThrow(/non eliminabile/);
  });
});
