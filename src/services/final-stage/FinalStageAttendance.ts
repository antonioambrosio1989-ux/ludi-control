import type { Match } from "@/src/types/Match";
import type { CloudMatchReport } from "@/src/services/match/FirebaseMatchReportRepository";

export type AttendanceCounts = { p: number; sv: number; total: number };

export function isRegularAttendanceMatch(match: Match, seasonId: string): boolean {
  return match.seasonId === seasonId &&
    (match.matchType === undefined || match.matchType === "regularSeason");
}

export function buildFinalStageAttendance(
  seasonId: string,
  matches: readonly Match[],
  reports: readonly CloudMatchReport[],
) {
  const byTeam = new Map<string, Map<string, AttendanceCounts>>();
  const incompleteTeams = new Set<string>();
  const reportsByMatch = new Map<string, CloudMatchReport>();
  const ambiguousReports = new Set<string>();
  for (const report of reports) {
    if (report.seasonId !== undefined && report.seasonId !== seasonId) continue;
    const former = reportsByMatch.get(String(report.matchId));
    if (!former || report.version > former.version) {
      reportsByMatch.set(String(report.matchId), report);
      ambiguousReports.delete(String(report.matchId));
    } else if (report.version === former.version && report !== former) {
      ambiguousReports.add(String(report.matchId));
    }
  }
  const seenMatches = new Set<string>();
  for (const match of matches) {
    if (!isRegularAttendanceMatch(match, seasonId) || seenMatches.has(match.id)) continue;
    seenMatches.add(match.id);
    // Calendar-only, cancelled, and not-yet-published matches never award attendance.
    const concluded = match.status === "played" || match.status === "walkover";
    const report = reportsByMatch.get(String(match.id));
    const data = report?.data;
    const home = String(match.homeTeamId);
    const away = String(match.awayTeamId);
    const markIncomplete = () => { incompleteTeams.add(home); incompleteTeams.add(away); };
    if (!concluded) {
      if (match.status !== "cancelled" && report?.status === "published" &&
          (data?.status === "played" || data?.status === "walkover")) markIncomplete();
      continue;
    }
    if (!data || ambiguousReports.has(String(match.id)) || report?.status !== "published" ||
        data.status !== match.status || String(data.matchId) !== String(match.id) ||
        !Array.isArray(data.homePresentPlayerIds) || !Array.isArray(data.awayPresentPlayerIds)) {
      markIncomplete();
      continue;
    }
    if (match.status === "walkover" && ![home, away].includes(String(data.walkoverWinnerTeamId))) {
      markIncomplete();
      continue;
    }
    const homeIds = new Set(data.homePresentPlayerIds.map(String));
    const awayIds = new Set(data.awayPresentPlayerIds.map(String));
    const performances = Object.values(data.performances ?? {});
    for (const [teamId, ids, opposite] of [[home, homeIds, awayIds], [away, awayIds, homeIds]] as const) {
      if (match.status === "walkover" && String(data.walkoverWinnerTeamId) !== teamId) continue;
      let players = byTeam.get(teamId);
      if (!players) { players = new Map(); byTeam.set(teamId, players); }
      for (const id of ids) {
        if (!id || id.startsWith("__ludi_temp_")) continue;
        if (opposite.has(id)) { markIncomplete(); continue; }
        const entries = performances.filter(performance => String(performance.playerId) === id);
        if (match.status !== "walkover" && (entries.length > 1 ||
            (entries.length === 1 && String(entries[0].teamId) !== teamId))) {
          markIncomplete();
          continue;
        }
        const performance = entries[0];
        const rated = match.status !== "walkover" && performance?.status === "rated" &&
          typeof performance.vote === "number" && Number.isFinite(performance.vote);
        const previous = players.get(id) ?? { p: 0, sv: 0, total: 0 };
        players.set(id, { p: previous.p + Number(rated), sv: previous.sv + Number(!rated), total: previous.total + 1 });
      }
    }
  }
  return { byTeam, incompleteTeams };
}
