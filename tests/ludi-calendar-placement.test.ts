import { describe, it, expect } from "vitest";
import { getCalendarMatchweek, groupCalendarMatches, parseCalendarMatchweek } from "@/src/services/calendar/CalendarPlacement";
import { mapMatch } from "@/src/lib/firestore/mappers/MatchDocumentMapper";

const raw = { seasonId: "championship_2026-27", matchweek: 2, matchweekId: "mw2", matchType: "regularSeason", homeTeamId: "stoke", awayTeamId: "wolves", date: "2026-09-20", time: "21:00", status: "played", published: true, homeScore: 3, awayScore: 8 };
describe("C3A calendar placement", () => {
  it("keeps legacy mapping unchanged", () => {
    const match = mapMatch("m1", raw);
    expect(Object.hasOwn(match, "calendarMatchweek")).toBe(false);
    expect(getCalendarMatchweek(match)).toBe(2);
  });
  it("reads a moved match without changing sporting fields", () => {
    const legacy = mapMatch("m1", raw);
    const moved = mapMatch("m1", { ...raw, calendarMatchweek: 11 });
    expect(moved).toEqual({ ...legacy, calendarMatchweek: 11 });
    expect(getCalendarMatchweek(moved)).toBe(11);
    expect(moved.matchweek).toBe(2);
    expect(moved.matchweekId).toBe("mw2");
  });
  it.each([undefined, null, "11", 0, -1, 1.5, 101, Infinity, NaN])("rejects malformed placement %s", value => {
    expect(parseCalendarMatchweek(value)).toBeUndefined();
    expect(getCalendarMatchweek(mapMatch("m1", { ...raw, calendarMatchweek: value }))).toBe(2);
  });
  it("ignores calendar placement on title playoff", () => {
    const match = mapMatch("m1", { ...raw, matchType: "titlePlayoff", calendarMatchweek: 11 });
    expect(Object.hasOwn(match, "calendarMatchweek")).toBe(false);
    expect(getCalendarMatchweek(match)).toBe(2);
  });
  it("groups each match exactly once and preserves identity", () => {
    const moved = Object.freeze(mapMatch("m1", { ...raw, calendarMatchweek: 11 }));
    const other = Object.freeze(mapMatch("m2", raw));
    const grouped = groupCalendarMatches(Object.freeze([moved, other]));
    expect([...grouped.keys()]).toEqual([2, 11]);
    expect(grouped.get(2)?.[0]).toBe(other);
    expect(grouped.get(11)?.[0]).toBe(moved);
    expect(moved.matchweek).toBe(2);
  });
  it("rejects duplicate IDs", () => {
    const match = mapMatch("m1", raw);
    expect(() => groupCalendarMatches([match, match])).toThrow();
  });
});
