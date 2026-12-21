import { belongsToGameWindow, gameRoundKey, gameWeekDate, gameWeekNumber } from "../WeeklyGameSession";
import { survivorWeekWindow } from "./SurvivorWeek";

export type SourceMatch = { id: string } & Record<string, unknown>;
export type SourceReport = Record<string, unknown>;
export type FrozenMatch = {
  id: string; date: string; time: string; homeTeamId: string; awayTeamId: string;
};
export type SurvivorRound = {
  number: number;
  closesAt: string;
  matches: FrozenMatch[];
  neutralIds: string[];
};
export type SurvivorCalendarState = {
  seasonId: string;
  startDate: string;
  fullWeekFrom?: string; // earlier persisted sessions retain their original five-day window
  legacyRounds: SurvivorRound[] | null; // null until the legacy cutover
  rounds: SurvivorRound[];
};
export type HistoricalChoice = { choices?: Record<string, { matchId: string; matchweek: number }> };

export function kickoff(match: { date?: unknown; time?: unknown }) {
  return `${String(match.date ?? "")} ${String(match.time ?? "00:00")}`;
}
function nextMonday(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 7);
  return d.toISOString().slice(0, 10);
}
function freezeMatch(match: SourceMatch): FrozenMatch {
  return { id: match.id, date: String(match.date ?? ""), time: String(match.time ?? "00:00"),
    homeTeamId: String(match.homeTeamId ?? ""), awayTeamId: String(match.awayTeamId ?? "") };
}
function isEligible(match: SourceMatch) {
  const home = String(match.homeTeamId ?? ""), away = String(match.awayTeamId ?? "");
  return match.published !== false && !!home && !!away && home !== away &&
    home !== "__ludi_bye__" && away !== "__ludi_bye__" &&
    !["cancelled", "postponed"].includes(String(match.status ?? "").toLowerCase()) &&
    /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(String(match.time ?? ""));
}
function makeRound(number: number, matches: SourceMatch[]): SurvivorRound | null {
  const unique = [...new Map(matches.map(m => [m.id, freezeMatch(m)])).values()]
    .sort((a,b) => kickoff(a).localeCompare(kickoff(b)) || a.id.localeCompare(b.id));
  return unique.length ? { number, closesAt: kickoff(unique[0]), matches: unique, neutralIds: [] } : null;
}
export function weeklyRound(matches: SourceMatch[], monday: string, fullWeek = true): SurvivorRound | null {
  const window = survivorWeekWindow(monday, fullWeek), number = gameWeekNumber(monday);
  if (!window || window.monday !== monday || number === null) return null;
  return makeRound(number, matches.filter(m => isEligible(m) && belongsToGameWindow(String(m.date ?? ""), window)));
}
export function legacyRounds(matches: SourceMatch[], start: number, through: number): SurvivorRound[] {
  return [...new Set(matches.map(m => Number(m.matchweek)))]
    .filter(n => Number.isInteger(n) && n >= start && n <= through)
    .sort((a,b) => a-b).flatMap(n => {
      const round = makeRound(n, matches.filter(m => Number(m.matchweek) === n));
      return round ? [round] : [];
    });
}
export function initialCalendarState(input: {
  seasonId: string; now: string; matches: SourceMatch[]; entries: HistoricalChoice[];
  legacyStart: number | null; legacyCurrent: number | null;
}): SurvivorCalendarState {
  const window = survivorWeekWindow(input.now.slice(0,10));
  if (!window) throw new Error("INVALID_GAME_DATE");
  const round = weeklyRound(input.matches, window.monday);
  // Never create a new live round after its kickoff, or in parallel to an
  // already selected legacy round for this civil week.
  const legacyCurrent = input.legacyCurrent;
  const picked = new Set(input.entries.flatMap(e => Object.keys(e.choices ?? {}).filter(k => /^mw\d+$/.test(k)).map(k => Number(k.slice(2)))));
  const legacyStartedThisWeek = input.entries.length > 0 && [...picked, ...(legacyCurrent===null?[]:[legacyCurrent])].some(number=>{
    const legacy = legacyRounds(input.matches,number,number)[0];
    return !!legacy && belongsToGameWindow(legacy.closesAt.slice(0,10),window) &&
      (legacy.closesAt<=input.now || picked.has(number));
  });
  const defer = input.now.slice(0,10) >= window.endExclusive ||
    (!!round && round.closesAt <= input.now) || legacyStartedThisWeek;
  const startDate = defer ? nextMonday(window.monday) : window.monday;
  return { seasonId: input.seasonId, startDate, fullWeekFrom: startDate,
    legacyRounds: input.legacyStart === null || input.entries.length === 0 ? [] : null, rounds: [] };
}
function reportIsNeutral(report: SourceReport | undefined, windowStart: string | null, match: SourceMatch | undefined) {
  const status = String(report?.status ?? "").toLowerCase();
  if (status !== "postponed" && status !== "cancelled") return false;
  if (!windowStart) return true;
  // A recovery can still have the published postponed report from the
  // previous week. Only a report from this session or the live calendar
  // cancellation can settle the new session as neutral.
  return String(report?.publishedDate ?? "") >= windowStart ||
    ["postponed","cancelled"].includes(String(match?.status ?? "").toLowerCase());
}
export function updateCalendarState(input: {
  state: SurvivorCalendarState; now: string; matches: SourceMatch[]; reports: Map<string,SourceReport>;
  entries: HistoricalChoice[]; legacyStart: number | null; legacyCurrent: number | null;
}): SurvivorCalendarState {
  const { now, matches, reports } = input;
  const today = now.slice(0,10);
  const currentMonday = survivorWeekWindow(today)?.monday;
  if (!currentMonday) throw new Error("INVALID_GAME_DATE");
  // Keep old history and never extend a round that has already locked.
  // With no participants, an open round can safely adopt the full week now.
  const currentRound = input.state.rounds.find(r => r.number === gameWeekNumber(currentMonday));
  const oldWindow = survivorWeekWindow(currentMonday, false)!;
  const keepCurrent = input.entries.length > 0 || today >= oldWindow.endExclusive ||
    (!!currentRound && now >= currentRound.closesAt);
  const transition = keepCurrent ? nextMonday(currentMonday) : currentMonday;
  const fullWeekFrom = input.state.fullWeekFrom ??
    (transition < input.state.startDate ? input.state.startDate : transition);
  const state = { ...input.state, fullWeekFrom };
  const windowFor = (monday: string) => survivorWeekWindow(monday, monday >= fullWeekFrom);
  if (today < state.startDate) return state;
  const published = matches.filter(m => m.published !== false);
  let historical = state.legacyRounds;
  if (historical === null) {
    const picked = new Set(input.entries.flatMap(e => Object.keys(e.choices ?? {}).filter(k => /^mw\d+$/.test(k)).map(k => Number(k.slice(2)))));
    const max = Math.max(input.legacyCurrent ?? 0, ...picked);
    // Keep every recorded historical choice, including an unresolved round.
    // Do not create a new legacy round merely because a future sporting MW exists.
    historical = legacyRounds(published, input.legacyStart ?? max, max)
      .filter(r => picked.has(r.number) || r.closesAt.slice(0,10) < state.startDate);
    for (const entry of input.entries) {
      for (const [key,choice] of Object.entries(entry.choices??{})) {
        if (!/^mw\d+$/.test(key)) continue;
        const oldRound=historical.find(r=>r.number===Number(key.slice(2)));
        if (!oldRound?.matches.some(m=>m.id===choice.matchId)) throw new Error("SURVIVOR_LEGACY_INCOMPLETE");
      }
    }
  }
  const byId = new Map(matches.map(m => [m.id,m]));
  const rounds = new Map(state.rounds.map(r => [r.number,r]));
  // Backfill only civil weeks with dated fixtures, never enumerate synthetic
  // sporting numbers. Missing/holiday weeks are not rounds.
  const candidateMondays = new Set(published.flatMap(m => {
    const w=survivorWeekWindow(String(m.date ?? ""));
    return w && w.monday >= state.startDate && w.monday <= today ? [w.monday] : [];
  }));
  for (const monday of candidateMondays) {
    const candidate = weeklyRound(published,monday,monday >= fullWeekFrom);
    if (!candidate) continue;
    const existing = rounds.get(candidate.number);
    if (!existing) rounds.set(candidate.number,candidate);
    else if (now < existing.closesAt && today < (windowFor(monday)?.endExclusive ?? "")) {
      // The weekly schedule may still be published in batches before kickoff.
      // Keep every already visible fixture (and every pick); accept added fixtures
      // until the first cutoff only. Never move an established cutoff forward.
      const merged = new Map(existing.matches.map(m => [m.id,m]));
      for (const match of candidate.matches) if (!merged.has(match.id)) merged.set(match.id,match);
      rounds.set(candidate.number,{...existing,
        closesAt:candidate.closesAt<existing.closesAt?candidate.closesAt:existing.closesAt,
        matches:[...merged.values()].sort((a,b)=>kickoff(a).localeCompare(kickoff(b))||a.id.localeCompare(b.id))});
    }
  }
  function reconcile(round: SurvivorRound): SurvivorRound {
    const date=gameWeekDate(round.number), window=date?windowFor(date):null;
    const neutral=new Set(round.neutralIds);
    let cutoff=round.closesAt;
    for (const m of round.matches) {
      const live=byId.get(m.id), status=String(live?.status ?? "").toLowerCase();
      if (window && (!live || live.published === false || !belongsToGameWindow(String(live.date ?? ""),window) ||
          status === "postponed" || status === "cancelled" || String(live.homeTeamId ?? "")!==m.homeTeamId || String(live.awayTeamId ?? "")!==m.awayTeamId)) neutral.add(m.id);
      if (status === "cancelled" || reportIsNeutral(reports.get(m.id),date,live)) neutral.add(m.id);
      // A schedule adjustment may shorten a cutoff, never reopen a closed round.
      if (window && live && !neutral.has(m.id) && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(String(live.time ?? ""))) {
        const updated=kickoff({date:live.date,time:live.time});
        if (updated<cutoff) cutoff=updated;
      }
    }
    return { ...round, closesAt: cutoff, neutralIds: [...neutral].sort() };
  }
  return { ...state, legacyRounds:historical.map(reconcile), rounds:[...rounds.values()].sort((a,b)=>a.number-b.number).map(reconcile) };
}
export function getRoundReport(round: SurvivorRound, match: FrozenMatch, reports: Map<string,SourceReport>): SourceReport | undefined {
  if (round.neutralIds.includes(match.id)) return {status:"postponed"};
  const report=reports.get(match.id);
  const date=gameWeekDate(round.number);
  if (date && report) {
    const published=String(report.publishedDate ?? "");
    if (published && published<date) return undefined;
    if (!published && ["postponed","cancelled"].includes(String(report.status))) return undefined;
  }
  return report;
}
