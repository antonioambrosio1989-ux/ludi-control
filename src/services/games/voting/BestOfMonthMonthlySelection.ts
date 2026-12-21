export const MONTHLY_SUGGESTION_LIMIT = 7;

type Data = Record<string, unknown>;
export type MonthlyRow = { id: string; data: Data };
export type MonthAssignment = {
  month: string;
  reason: "matchweek" | "recovery" | "inferredRecovery" | "dateOnly";
};
export type MonthlyPerformance = {
  matchId: string; date: string; time: string; matchweek: number | null;
  opponent: string; vote: number | null; isMvp: boolean;
  goals: number; assists: number; cleanSheet: boolean;
  attribution: MonthAssignment["reason"];
};
export type MonthlySuggestion = {
  playerId: string; label: string; teamId: string; teamName: string;
  appearances: number; teamMatches: number; ratedMatches: number; averageVote: number;
  performances: MonthlyPerformance[];
};

const obj = (v: unknown): Data => v && typeof v === "object" && !Array.isArray(v) ? v as Data : {};
const str = (v: unknown): string => typeof v === "string" ? v.trim() : "";
const id = (v: unknown): string => typeof v === "number" && Number.isFinite(v) ? String(v) : str(v);
const ids = (v: unknown): string[] => Array.isArray(v) ? v.map(id).filter(Boolean) : [];
const week = (v: unknown): number | null => typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null;
const count = (v: unknown): number | null => typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
const list = (v: unknown): Data[] => Array.isArray(v) ? v.map(obj) : [];
const day = (v: unknown): number | null => {
  const d = str(v);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  const n = Date.parse(d + "T00:00:00Z");
  return Number.isFinite(n) && new Date(n).toISOString().slice(0, 10) === d ? n / 86400000 : null;
};

function isCalendarFixture(m: Data, seasonId: string, competitionId: string): boolean {
  const h = id(m.homeTeamId), a = id(m.awayTeamId);
  return m.seasonId === seasonId && (!m.competitionId || m.competitionId === competitionId) &&
    (!m.matchType || m.matchType === "regularSeason") && m.published !== false &&
    !!h && !!a && h !== a && h !== "__ludi_bye__" && a !== "__ludi_bye__" && m.isBye !== true &&
    ["scheduled", "live", "finished", "played"].includes(str(m.status)) && day(m.date) !== null;
}

function uniqueMatches(rows: readonly MonthlyRow[]): MonthlyRow[] {
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row.id || seen.has(row.id)) throw new Error("MONTHLY_MATCH_DUPLICATE");
    seen.add(row.id);
  }
  return [...rows];
}

/** Ordinary games use their original sporting week. Explicit recoveries and
 * moved fixtures use the real date. For legacy data without a recovery marker,
 * the largest seven-day cluster is the ordinary week; outliers use actual dates.
 * A tied cluster uses the earliest start; tied month counts use the later month.
 * Only dated, published calendar fixtures are used for allocation. */
export function assignMonthlyFixtures(rows: readonly MonthlyRow[], seasonId: string, competitionId: string): Map<string, MonthAssignment> {
  const result = new Map<string, MonthAssignment>();
  const byWeek = new Map<number, MonthlyRow[]>();
  for (const row of uniqueMatches(rows)) {
    const m = row.data;
    if (!isCalendarFixture(m, seasonId, competitionId)) continue;
    const mw = week(m.matchweek), calendarWeek = week(m.calendarMatchweek);
    const month = str(m.date).slice(0,7);
    if (m.calendarRecovery === true || (mw !== null && calendarWeek !== null && mw !== calendarWeek)) {
      result.set(row.id, { month, reason: "recovery" });
    } else if (mw === null) {
      result.set(row.id, { month, reason: "dateOnly" });
    } else {
      const group = byWeek.get(mw) ?? [];
      group.push(row); byWeek.set(mw, group);
    }
  }
  for (const group of byWeek.values()) {
    const sorted = [...group].sort((a,b) => str(a.data.date).localeCompare(str(b.data.date)) || a.id.localeCompare(b.id));
    let best: MonthlyRow[] = [];
    for (const first of sorted) {
      const start = day(first.data.date)!;
      const cluster = sorted.filter(r => day(r.data.date)! >= start && day(r.data.date)! <= start + 6);
      if (cluster.length > best.length) best = cluster;
    }
    const ordinary = new Set(best.map(r => r.id));
    const totals = new Map<string, number>();
    for (const row of best) {
      const month = str(row.data.date).slice(0,7);
      totals.set(month, (totals.get(month) ?? 0) + 1);
    }
    const month = [...totals].sort((a,b) => b[1] - a[1] || b[0].localeCompare(a[0]))[0][0];
    for (const row of sorted) {
      result.set(row.id, ordinary.has(row.id)
        ? { month, reason: "matchweek" }
        : { month: str(row.data.date).slice(0,7), reason: "inferredRecovery" });
    }
  }
  return result;
}

/** Pure selection; never persists a suggestion or changes a poll. */
export function calculateMonthlySuggestions(input: {
  seasonId: string; competitionId: string; month: string;
  matches: readonly MonthlyRow[]; reports: readonly MonthlyRow[];
  members: readonly MonthlyRow[]; players: readonly MonthlyRow[]; teams: readonly MonthlyRow[];
}): MonthlySuggestion[] {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(input.month)) throw new Error("INVALID_MONTH");
  const allocation = assignMonthlyFixtures(input.matches, input.seasonId, input.competitionId);
  const matches = new Map(input.matches.map(r => [r.id, r.data]));
  const players = new Map(input.players.map(r => [r.id, r.data]));
  const teams = new Map(input.teams.map(r => [r.id, r.data]));
  const teamName = (teamId: string) => str(teams.get(teamId)?.aliasName) || str(teams.get(teamId)?.name) || teamId;
  const membership = new Map<string, Data>();
  for (const {data: m} of input.members) {
    if (m.seasonId !== input.seasonId || ["withdrawn", "inactive", "transferred"].includes(str(m.status))) continue;
    if (id(m.teamId) && id(m.playerId)) membership.set(`${id(m.teamId)}::${id(m.playerId)}`, m);
  }
  const teamGames = new Map<string, number>();
  const performances = new Map<string, MonthlyPerformance[]>();
  const acceptedReports = new Set<string>();
  for (const {id: docId, data: rep} of input.reports) {
    if (rep.status !== "published" || (rep.seasonId !== undefined && rep.seasonId !== input.seasonId)) continue;
    const matchId = id(rep.matchId) || docId;
    const match = matches.get(matchId), assigned = allocation.get(matchId);
    if (!match || assigned?.month !== input.month || match.status !== "played") continue;
    const data = obj(rep.data);
    if (!["played", "finished"].includes(str(data.status))) continue;
    if (data.matchId !== undefined && id(data.matchId) !== matchId) throw new Error("MONTHLY_REPORT_MISMATCH");
    if (acceptedReports.has(matchId)) throw new Error("MONTHLY_REPORT_DUPLICATE");
    acceptedReports.add(matchId);
    const home = id(match.homeTeamId), away = id(match.awayTeamId);
    const homeIds = new Set(ids(data.homePresentPlayerIds)), awayIds = new Set(ids(data.awayPresentPlayerIds));
    for (const pid of homeIds) if (awayIds.has(pid)) throw new Error("MONTHLY_PLAYER_BOTH_TEAMS");
    for (const teamId of [home, away]) teamGames.set(teamId, (teamGames.get(teamId) ?? 0) + 1);
    const stats = Object.values(obj(data.performances)).map(obj);
    const goals = list(data.goals).filter(g => g.type !== "ownGoal");
    for (const [teamId, present, opponentId, conceded] of [[home, homeIds, away, data.awayScore], [away, awayIds, home, data.homeScore]] as const) {
      for (const playerId of present) {
        const key = `${teamId}::${playerId}`, member = membership.get(key);
        if (!member) continue;
        const p = stats.find(p => id(p.playerId) === playerId && (!id(p.teamId) || id(p.teamId) === teamId));
        const vote = p?.status === "rated" && typeof p.vote === "number" && Number.isFinite(p.vote) ? p.vote : null;
        const entries = performances.get(key) ?? [];
        // Mirrors the profile statistics: goal events, assists from saved performance with event fallback,
        // official tabellino MVP, and clean sheet only for a goalkeeper with zero goals conceded.
        entries.push({
          matchId, date: str(match.date), time: str(match.time), matchweek: week(match.matchweek),
          opponent: teamName(opponentId), vote, isMvp: id(data.mvpPlayerId) === playerId,
          goals: goals.filter(g => id(g.scorerPlayerId) === playerId).length,
          assists: count(p?.assists) ?? goals.filter(g => id(g.assistPlayerId) === playerId).length,
          cleanSheet: (str(member.role) || str(players.get(playerId)?.role)) === "Portiere" && conceded === 0,
          attribution: assigned.reason,
        });
        performances.set(key, entries);
      }
    }
  }
  const result: MonthlySuggestion[] = [];
  for (const [key, entries] of performances) {
    const pos = key.indexOf("::"), teamId = key.slice(0,pos), playerId = key.slice(pos+2);
    const teamMatches = teamGames.get(teamId) ?? 0;
    const votes = entries.map(e => e.vote).filter((v): v is number => v !== null);
    if (!teamMatches || entries.length < Math.ceil(teamMatches / 2) || !votes.length) continue;
    const player = players.get(playerId);
    const label = `${str(player?.firstName)} ${str(player?.lastName)}`.trim();
    if (!label) continue;
    entries.sort((a,b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time) || a.matchId.localeCompare(b.matchId));
    result.push({ playerId, label, teamId, teamName: teamName(teamId), appearances: entries.length, teamMatches,
      ratedMatches: votes.length, averageVote: votes.reduce((a,b)=>a+b,0)/votes.length, performances: entries });
  }
  result.sort((a,b) => b.averageVote-a.averageVote || b.ratedMatches-a.ratedMatches || b.appearances-a.appearances ||
    a.label.localeCompare(b.label,"it") || a.playerId.localeCompare(b.playerId) || a.teamId.localeCompare(b.teamId));
  // A transfer/duplicate current registration must not occupy two suggestion slots.
  const seen = new Set<string>();
  return result.filter(r => !seen.has(r.playerId) && !!seen.add(r.playerId)).slice(0, MONTHLY_SUGGESTION_LIMIT);
}
