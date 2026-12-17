import { test } from "vitest";
import assert from "node:assert/strict";
import { awardMatchesForWeek, awardMatchIds, awardsAssigned } from "../src/services/calendar/CalendarAwardMembership";

const original = [
  { id: "ox-stock", matchweek: 11, calendarMatchweek: 12, matchType: "regularSeason" },
  { id: "other", matchweek: 11, matchType: "regularSeason" },
  { id: "twelve", matchweek: 12, matchType: "regularSeason" },
  { id: "playoff", matchweek: 12, matchType: "titlePlayoff" },
];
test("published week retains original sporting membership", () => {
  assert.deepEqual(awardMatchIds(awardMatchesForWeek(original, 11, { status: "published" })), ["other", "ox-stock"]);
});
test("unassigned week follows organizational membership", () => {
  assert.deepEqual(awardMatchIds(awardMatchesForWeek(original, 12, { status: "draft" })), ["ox-stock", "twelve"]);
  assert.deepEqual(awardMatchIds(awardMatchesForWeek(original, 11)), ["other"]);
});
test("new confirmed awards retain frozen membership even after later movement", () => {
  const ids = awardMatchIds(awardMatchesForWeek(original, 12));
  const later = original.map(m => m.id === "ox-stock" ? { ...m, calendarMatchweek: 13 } : m);
  assert.deepEqual(awardMatchIds(awardMatchesForWeek(later, 12, { status: "published", calendarAwardMatchIds: ids })), ids);
  assert.equal(original[0].matchweek, 11);
  assert.equal(original[0].calendarMatchweek, 12);
});
test("draft alone does not freeze, confirmed individual awards do", () => {
  assert.equal(awardsAssigned({ status: "draft" }), false);
  assert.equal(awardsAssigned({ status: "draft", topFiveConfirmed: true }), true);
  assert.equal(awardsAssigned({ goalOfTheWeek: { matchId: "ox-stock", playerId: "player" } }), true);
});
test("malformed frozen IDs fail closed", () => {
  assert.throws(() => awardMatchesForWeek(original, 12, { calendarAwardMatchIds: ["ox-stock", "ox-stock"] }));
});
