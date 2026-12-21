import { test } from "vitest";
import assert from "node:assert/strict";
import { resolveLudiWeekPublicationScope } from "../src/services/calendar/LudiWeekPublicationScope";
import { buildPublicationNewsFeed } from "../src/domain/news/PublicationNewsFeed";
import type { Match } from "../src/types/Match";
import type { CloudMatchReport } from "../src/services/match/FirebaseMatchReportRepository";
import type { MatchweekAwardsPublication } from "../src/types/MatchweekAwardsPublication";

const publication = { id: "p", seasonId: "s", matchweek: 12, status: "published", ludiWeekPublished: true,
  calendarAwardDateRange: { from: "2026-12-14", to: "2026-12-20" }, calendarAwardMatchIds: ["a", "b"] } as MatchweekAwardsPublication;
const matches = ["a","b","extra"].map((id, i) => ({ id, seasonId: "s", matchweek: i + 1,
  date: i === 0 ? "2026-12-21" : "2026-12-19", published: true, status: "played",
  homeTeamId: "home", awayTeamId: "away" }) as Match);
const reports = matches.map(match => ({ matchId: match.id, seasonId: "s", status: "published",
  data: { matchId: match.id, status: "played" } }) as CloudMatchReport);
const feed = (p: MatchweekAwardsPublication, m = matches, r = reports) => buildPublicationNewsFeed({
  seasonId: "s", publications: [p], communications: [], matches: m, reports: r,
});

test("hub and news use the frozen IDs, even if a fixture moves or another match enters the interval", () => {
  const resolved = resolveLudiWeekPublicationScope(matches, reports, publication);
  assert.equal(resolved.ready, true);
  assert.deepEqual(resolved.matches.map(match => match.id), ["a","b"]);
  assert.deepEqual(resolved.matches.map(match => match.matchweek), [12,12]);
  assert.equal(matches[0].matchweek, 1);
  assert.equal(resolved.matches[0].date, "2026-12-21");
  assert.equal(feed(publication)[0]?.linkUrl, "/ludi-week?matchweek=12");
});

test("missing match, withdrawn report, or malformed scope never creates a partial or ordinary hub", () => {
  for (const [p,m,r] of [
    [publication, matches.slice(1), reports],
    [publication, matches, reports.slice(1)],
    [publication, matches, [{ ...reports[0], status: "draft" }, ...reports.slice(1)]],
    [{ ...publication, calendarAwardMatchIds: ["a","a"] }, matches, reports],
    [{ ...publication, calendarAwardDateRange: { from: "2026-12-31", to: "2026-12-01" } }, matches, reports],
  ] as [MatchweekAwardsPublication, Match[], CloudMatchReport[]][]) {
    const result = resolveLudiWeekPublicationScope(m,r,p);
    assert.equal(result.ready,false);
    assert.deepEqual(result.matches,[]);
    assert.deepEqual(feed(p,m,r),[]);
  }
});

test("ordinary published week still uses original sporting membership", () => {
  const p = { ...publication, matchweek: 1, calendarAwardDateRange: undefined, calendarAwardMatchIds: undefined };
  const result = resolveLudiWeekPublicationScope(matches,reports,p);
  assert.equal(result.ready,true);
  assert.deepEqual(result.matches.map(match => match.id),["a"]);
  assert.equal(feed(p).length,1);
});
