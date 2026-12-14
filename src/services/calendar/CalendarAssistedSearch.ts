import { MAX_VALIDATION_BODY_BYTES, validCalendarId, validCalendarWeek, type CalendarValidationCommand } from "./CalendarReorganizationValidation";
import type { ReorganizationSearch } from "./LudiCalendarReorganization";

export type CalendarAssistedSearchCommand = Omit<CalendarValidationCommand, "plan"> & {
  allowReplacements: boolean;
  deep: boolean;
};
export type CalendarAssistedSearchResult = {
  status: "found" | "none" | "complete" | "stale" | "blocked";
  readOnly: true;
  writeEnabled: false;
  issues: string[];
  rejectedCandidates: number;
  search?: ReorganizationSearch;
};
export function assistedResult(status: CalendarAssistedSearchResult["status"], issues: string[] = [], rejectedCandidates = 0, search?: ReorganizationSearch): CalendarAssistedSearchResult {
  return { status, readOnly: true, writeEnabled: false, issues, rejectedCandidates, ...(search ? { search } : {}) };
}
export function parseCalendarAssistedSearchCommand(value: unknown): CalendarAssistedSearchCommand {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Richiesta ricerca non valida.");
  const row = value as Record<string, unknown>;
  const keys = ["seasonId", "targetMatchweek", "includeIncompleteWeeks", "baseline", "allowReplacements", "deep"];
  if (Object.keys(row).length !== keys.length || keys.some(k => !Object.prototype.hasOwnProperty.call(row,k)) ||
      !validCalendarId(row.seasonId) || !validCalendarWeek(row.targetMatchweek) || typeof row.includeIncompleteWeeks !== "boolean" ||
      typeof row.baseline !== "string" || !row.baseline.startsWith('["calendar-v1",') || row.baseline.length > MAX_VALIDATION_BODY_BYTES ||
      typeof row.allowReplacements !== "boolean" || typeof row.deep !== "boolean") throw new Error("Richiesta ricerca non valida.");
  return { seasonId: row.seasonId, targetMatchweek: row.targetMatchweek, includeIncompleteWeeks: row.includeIncompleteWeeks,
    baseline: row.baseline, allowReplacements: row.allowReplacements, deep: row.deep };
}
