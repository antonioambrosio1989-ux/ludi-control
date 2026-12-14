import { MAX_VALIDATION_BODY_BYTES, parseCalendarValidationCommand, type CalendarValidationCommand } from "./CalendarReorganizationValidation";

/** A reviewed sporting projection is not a permission token. It must match a fresh server projection. */
export type CalendarApplyCommand = { validation: CalendarValidationCommand; reviewedSporting: string };
export type CalendarApplyReceipt = {
  status: "applied";
  auditId: string;
  replayed: boolean;
  movedMatchIds: string[];
  removedMatchIds: string[];
  createdMatchIds: string[];
  backups: number;
};
export type CalendarApplyFailure = { status: "blocked" | "invalid" | "stale"; issues: string[] };
export type CalendarApplyResult = CalendarApplyReceipt | CalendarApplyFailure;

export function parseCalendarApplyCommand(value: unknown): CalendarApplyCommand {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Bozza non valida.");
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== 2 || !Object.prototype.hasOwnProperty.call(row, "validation") ||
      typeof row.reviewedSporting !== "string" || row.reviewedSporting.length > MAX_VALIDATION_BODY_BYTES ||
      !row.reviewedSporting.startsWith('{"version":"sporting-v1",')) throw new Error("Proiezione sportiva non valida.");
  return { validation: parseCalendarValidationCommand(row.validation), reviewedSporting: row.reviewedSporting };
}
