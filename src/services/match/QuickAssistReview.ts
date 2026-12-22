import type { MatchWizardData } from "@/src/types/MatchWizardData";

export type AssistReviewState = "pending" | "in_progress" | "completed";
export type AssistReviewMarker = {
  state: Exclude<AssistReviewState, "pending">;
  reportVersion: number;
};
export type AssistReport = {
  matchId: string;
  seasonId?: string;
  status: string;
  version: number;
  data: MatchWizardData;
  assistReview?: AssistReviewMarker;
};
export type AssistMatch = {
  id: string;
  seasonId: string;
  status: string;
  homeTeamId: string | number;
  awayTeamId: string | number;
};
export type AssistRow = {
  playerId: string;
  teamId: string;
  goals: number;
  assists: number;
  linkedAssists: number;
  maxAssists: number;
};
export type AssistEntry = { playerId: string; assists: number };
export type AssistReviewRequest = {
  expectedVersion: number;
  state: "in_progress" | "completed";
  entries: AssistEntry[];
};
export class AssistReviewError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
    this.name = "AssistReviewError";
  }
}
function fail(code: string): never { throw new AssistReviewError(code); }
const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const identifier = (v: unknown): string => {
  if ((typeof v !== "string" && typeof v !== "number") ||
      (typeof v === "number" && !Number.isSafeInteger(v))) fail("INVALID_ID");
  const s = String(v);
  if (!s || s.trim() !== s || s.includes("/")) fail("INVALID_ID");
  return s;
};

export function getAssistReviewState(report: AssistReport): AssistReviewState {
  const marker = report.assistReview;
  if (marker?.reportVersion === report.version &&
      (marker.state === "in_progress" || marker.state === "completed")) return marker.state;
  // Existing nonzero totals are not evidence that video review was completed.
  return Object.values(report.data.performances).some(p => count(p.assists) && p.assists > 0)
    ? "in_progress" : "pending";
}

/**
 * The ordinary report uses the beneficiary team on goal events, including own goals.
 * Individual assists are stored on performances, not inferred from goal events.
 * Existing explicit event links are preserved and form the lower bound.
 */
export function inspectQuickAssistReport(match: AssistMatch, report: AssistReport) {
  const data = report.data;
  if (match.id !== report.matchId || data.matchId !== match.id ||
      (report.seasonId !== undefined && report.seasonId !== match.seasonId))
    fail("STALE_MATCH");
  if (report.status !== "published" || match.status !== "played" ||
      !["played", "finished"].includes(data.status)) fail("REPORT_NOT_ELIGIBLE");
  if (!count(report.version) || report.version < 1 ||
      report.version === Number.MAX_SAFE_INTEGER) fail("INVALID_VERSION");
  const home = identifier(match.homeTeamId), away = identifier(match.awayTeamId);
  if (home === away || !count(data.homeScore) || !count(data.awayScore))
    fail("INVALID_SCORE");
  const scores = new Map([[home, data.homeScore], [away, data.awayScore]]);
  const present = new Map<string, string>();
  for (const [ids, team] of [[data.homePresentPlayerIds, home], [data.awayPresentPlayerIds, away]] as const) {
    if (!Array.isArray(ids)) fail("INVALID_ATTENDANCE");
    for (const raw of ids) {
      const id = identifier(raw);
      if (present.has(id)) fail("DUPLICATE_PLAYER");
      present.set(id, team);
    }
  }
  if (!data.performances || typeof data.performances !== "object" || Array.isArray(data.performances))
    fail("INVALID_PERFORMANCE");
  const rows = new Map<string, AssistRow>();
  for (const [key, p] of Object.entries(data.performances)) {
    if (!p || identifier(p.playerId) !== key ||
        !present.has(key) || present.get(key) !== identifier(p.teamId) ||
        !["rated", "sv"].includes(p.status) || !count(p.goals) || !count(p.assists))
      fail("INVALID_PERFORMANCE");
    rows.set(key, { playerId: key, teamId: identifier(p.teamId), goals: p.goals,
      assists: p.assists, linkedAssists: 0, maxAssists: 0 });
  }
  if (rows.size !== present.size || rows.size === 0) fail("INVALID_ATTENDANCE");
  const eventCounts = new Map([[home, 0], [away, 0]]);
  const ownGoals = new Map([[home, 0], [away, 0]]);
  const scored = new Map<string, number>();
  const seen = new Set<string>();
  if (!Array.isArray(data.goals)) fail("INVALID_GOALS");
  for (const goal of data.goals) {
    const id = identifier(goal.id), team = identifier(goal.teamId), scorer = identifier(goal.scorerPlayerId);
    if (seen.has(id)) fail("DUPLICATE_GOAL");
    seen.add(id);
    if (!scores.has(team) || !rows.has(scorer) ||
        !["action", "penalty", "freeKick", "freeShot", "ownGoal"].includes(goal.type))
      fail("INVALID_GOALS");
    const own = goal.type === "ownGoal";
    if ((rows.get(scorer)!.teamId === team) === own) fail("INVALID_GOALS");
    eventCounts.set(team, eventCounts.get(team)! + 1);
    if (own) ownGoals.set(team, ownGoals.get(team)! + 1);
    else scored.set(scorer, (scored.get(scorer) ?? 0) + 1);
    if (goal.assistPlayerId !== undefined && goal.assistPlayerId !== null && goal.assistPlayerId !== "") {
      const assister = identifier(goal.assistPlayerId);
      const row = rows.get(assister);
      if (own || assister === scorer || !row || row.teamId !== team) fail("INVALID_LINKED_ASSIST");
      row.linkedAssists++;
    }
  }
  for (const [team, score] of scores) {
    if (eventCounts.get(team) !== score) fail("INVALID_SCORE");
  }
  const limits = new Map([[home, data.homeScore - ownGoals.get(home)!], [away, data.awayScore - ownGoals.get(away)!]]);
  for (const row of rows.values()) {
    if ((scored.get(row.playerId) ?? 0) !== row.goals) fail("INVALID_GOALS");
    row.maxAssists = limits.get(row.teamId)! - row.goals;
    if (row.maxAssists < row.linkedAssists) fail("INVALID_LINKED_ASSIST");
  }
  return { rows: [...rows.values()], state: getAssistReviewState(report), version: report.version,
    teams: [{ teamId: home, maxAssists: limits.get(home)! }, { teamId: away, maxAssists: limits.get(away)! }] };
}

/** Pure plan: no writes, no mutations, no goal-event reconstruction. */
export function planQuickAssistReview(match: AssistMatch, report: AssistReport, request: AssistReviewRequest) {
  if (!request || request.expectedVersion !== report.version) fail("STALE_VERSION");
  if (!["in_progress", "completed"].includes(request.state)) fail("INVALID_REVIEW_STATE");
  const preview = inspectQuickAssistReport(match, report);
  const known = new Map(preview.rows.map(row => [row.playerId, row]));
  if (!Array.isArray(request.entries) || request.entries.length !== known.size)
    fail("INVALID_ASSIST_ENTRIES");
  const seen = new Set<string>();
  const totals = new Map(preview.teams.map(t => [t.teamId, 0]));
  const performances = { ...report.data.performances };
  let changed = 0;
  for (const entry of request.entries) {
    if (!entry || typeof entry.playerId !== "string" || seen.has(entry.playerId)) fail("INVALID_ASSIST_ENTRIES");
    seen.add(entry.playerId);
    const row = known.get(entry.playerId);
    if (!row || !count(entry.assists)) fail("INVALID_ASSIST_ENTRIES");
    if (entry.assists < row.linkedAssists) fail("LINKED_ASSIST_CONFLICT");
    if (entry.assists > row.maxAssists) fail("PLAYER_ASSIST_LIMIT");
    totals.set(row.teamId, totals.get(row.teamId)! + entry.assists);
    if (entry.assists !== row.assists) {
      changed++;
      performances[row.playerId] = { ...performances[row.playerId]!, assists: entry.assists };
    }
  }
  for (const team of preview.teams) {
    if (totals.get(team.teamId)! > team.maxAssists) fail("TEAM_ASSIST_LIMIT");
  }
  const noChange = changed === 0 &&
    report.assistReview?.reportVersion === report.version && report.assistReview.state === request.state;
  const version = noChange ? report.version : report.version + 1;
  return { data: changed ? { ...report.data, performances } : report.data,
    version, assistReview: { state: request.state, reportVersion: version } satisfies AssistReviewMarker,
    changedPlayers: changed, noChange };
}
