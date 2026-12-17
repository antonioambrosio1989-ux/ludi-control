import type { DisciplinarySuspension } from "../../types/DisciplinaryRecord";
type MatchEvidence = { id: string; date: string; time: string; matchweek: number };
export function calendarKickoff(match: MatchEvidence): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(match.date) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(match.time))
    throw new Error("Data gara disciplinare non verificabile: " + match.id);
  return match.date + " " + match.time;
}
/** Only automatic sanctions with known source and complete served IDs use chronological identity. */
export function calendarSuspensionDecision(suspension: DisciplinarySuspension, matchId: string, matches: readonly MatchEvidence[]): boolean | undefined {
  const served = suspension.servedMatchIds ?? [];
  if (suspension.sourceMatchId === matchId || served.includes(matchId)) return false;
  const current = matches.find(m => m.id === matchId);
  if (!current) throw new Error("Partita disciplinare non trovata.");
  // Manual / legacy sanctions without source match retain the established rule.
  if (!suspension.sourceMatchId) {
    if (suspension.reason !== "sportsJudge" || !suspension.createdAt) return undefined;
    const date = new Date(suspension.createdAt);
    if (!Number.isFinite(date.getTime())) return undefined;
    const parts = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Rome", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date);
    if (calendarKickoff(current) <= parts) return false;
  } else {
    const source = matches.find(m => m.id === suspension.sourceMatchId);
    if (!source) return undefined;
    if (calendarKickoff(current) <= calendarKickoff(source)) return false;
  }
  // Old records with missing match IDs cannot safely be served twice in the same stored week.
  if (suspension.servedMatches > new Set(served).size && (suspension.servedMatchweeks ?? []).includes(current.matchweek)) return false;
  for (const id of served) {
    const prior = matches.find(m => m.id === id);
    if (!prior) throw new Error("Gara di squalifica già scontata non verificabile.");
    if (calendarKickoff(prior) >= calendarKickoff(current)) return false; // do not rewrite previous service
  }
  return true;
}
