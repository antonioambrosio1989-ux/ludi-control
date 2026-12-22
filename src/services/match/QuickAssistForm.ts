import type { AssistEntry, AssistMatch, AssistReport, AssistReviewState, AssistRow } from "./QuickAssistReview";
import type { QuickAssistPreview } from "./QuickAssistAdminApi";

export const ASSIST_REVIEW_LABELS: Record<AssistReviewState, string> = {
  pending: "Da inserire",
  in_progress: "In lavorazione",
  completed: "Completati",
};

export function canOpenQuickAssist(match: AssistMatch, report: AssistReport | undefined, activeSeasonId: string | undefined): report is AssistReport {
  return Boolean(activeSeasonId && match.seasonId === activeSeasonId && match.status === "played" &&
    report && report.matchId === match.id && report.data?.matchId === match.id &&
    (report.seasonId === undefined || report.seasonId === activeSeasonId) &&
    report.status === "published" && ["played", "finished"].includes(report.data.status) &&
    Number.isSafeInteger(report.version) && report.version >= 1);
}

export type AssistValues = ReadonlyMap<string, number>;
export function initialAssistValues(rows: readonly AssistRow[]): AssistValues {
  return new Map(rows.map(row => [row.playerId, row.assists]));
}
export function getAssistTeamTotal(preview: QuickAssistPreview, values: AssistValues, teamId: string): number {
  return preview.rows.filter(row => row.teamId === teamId)
    .reduce((sum, row) => sum + (values.get(row.playerId) ?? 0), 0);
}
export function canAdjustAssist(preview: QuickAssistPreview, values: AssistValues, row: AssistRow, delta: -1 | 1): boolean {
  const value = values.get(row.playerId);
  if (typeof value !== "number" || !Number.isSafeInteger(value)) return false;
  if (delta === -1) return value > row.linkedAssists;
  const team = preview.teams.find(t => t.teamId === row.teamId);
  return Boolean(team && value < row.maxAssists && getAssistTeamTotal(preview, values, row.teamId) < team.maxAssists);
}
export function adjustAssist(preview: QuickAssistPreview, values: AssistValues, playerId: string, delta: -1 | 1): AssistValues {
  const row = preview.rows.find(r => r.playerId === playerId);
  if (!row || !canAdjustAssist(preview, values, row, delta)) return values;
  return new Map(values).set(playerId, values.get(playerId)! + delta);
}
export function getAssistFormEntries(preview: QuickAssistPreview, values: AssistValues): AssistEntry[] | null {
  if (values.size !== preview.rows.length || new Set(preview.rows.map(r => r.playerId)).size !== preview.rows.length) return null;
  const entries: AssistEntry[] = [];
  for (const row of preview.rows) {
    const n = values.get(row.playerId);
    if (typeof n !== "number" || !Number.isSafeInteger(n) || n < row.linkedAssists || n > row.maxAssists ||
        !preview.teams.some(t => t.teamId === row.teamId)) return null;
    entries.push({ playerId: row.playerId, assists: n });
  }
  if (preview.teams.some(t => getAssistTeamTotal(preview, values, t.teamId) > t.maxAssists)) return null;
  return entries;
}
export function assistFormDirty(preview: QuickAssistPreview, values: AssistValues): boolean {
  return preview.rows.some(row => values.get(row.playerId) !== row.assists);
}
