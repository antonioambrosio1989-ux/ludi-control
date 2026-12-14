import type { Firestore } from "firebase-admin/firestore";
import { assistedResult, type CalendarAssistedSearchCommand } from "../../services/calendar/CalendarAssistedSearch";
import { calendarValidationBaseline } from "../../services/calendar/CalendarReorganizationValidation";
import { buildAuthoritativeCalendarInput } from "./CalendarReorganizationValidator";
import { readCalendarValidationSnapshotInTransaction } from "./CalendarReorganizationValidationLoader";
import { readCalendarSportingEvidenceInTransaction, readCalendarReplacementReferences } from "./CalendarSportingProtectionLoader";
import { searchSportingReorganization } from "./CalendarAssistedSearchEngine";

export async function readAssistedCalendarSearch(db: Firestore, command: CalendarAssistedSearchCommand) {
  return db.runTransaction(async tx => {
    const base = await readCalendarValidationSnapshotInTransaction(db, tx, command.seasonId);
    const input = buildAuthoritativeCalendarInput(base, command);
    if (calendarValidationBaseline(input) !== command.baseline) return assistedResult("stale", ["Il calendario è cambiato. Chiudi e riapri la riorganizzazione."]);
    const sporting = await readCalendarSportingEvidenceInTransaction(db, tx, base, []);
    return searchSportingReorganization({ ...base, sporting }, command, ids => readCalendarReplacementReferences(db, tx, base, ids));
  }, { readOnly: true });
}
