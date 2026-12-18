import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { assertPlayerMergeUnlocked } from "../../services/player/playerMergeWriteGuard";
import { applyCalendarReorganization, CALENDAR_APPLY_AUDIT_COLLECTION, type CalendarApplyStore } from "./CalendarReorganizationApply";
import { calendarApplyWriteEnabled } from "./CalendarReorganizationApplyGate";
import { readProtectedCalendarSnapshotInTransaction } from "./CalendarSportingProtectionLoader";

/** Same C3C.3 transaction, admitted only by the explicit environment and actual database gate. */
export async function applyCalendarToAuthorizedDb(db: Firestore, uid: string, input: unknown) {
  if (!calendarApplyWriteEnabled(process.env, db)) throw new Error("Salvataggio calendario non abilitato per questo ambiente e database.");
  const store: CalendarApplyStore = {
    run: callback => db.runTransaction(async tx => {
      await assertPlayerMergeUnlocked(db, tx);
      const auditRef = (id: string) => db.collection(CALENDAR_APPLY_AUDIT_COLLECTION).doc(id);
      const matchRef = (id: string) => db.collection("matches").doc(id);
      return callback({
        async isAdminActive(adminUid) { const doc = await tx.get(db.collection("admins").doc(adminUid)); return doc.exists && doc.data()?.active === true; },
        async readAudit(id) { return (await tx.get(auditRef(id))).data() ?? null; },
        readSnapshot: command => readProtectedCalendarSnapshotInTransaction(db, tx, command),
        createAudit(id, audit) { tx.create(auditRef(id), { ...audit, createdAt: FieldValue.serverTimestamp() }); },
        createBackup(id, backup) { tx.create(auditRef(id).collection("matchBackups").doc(backup.matchId), { ...backup, backedUpAt: FieldValue.serverTimestamp() }); },
        // Intentionally no updatedAt, matchweek, matchweekId or other field modifications.
        moveMatch(id, calendarMatchweek) { tx.update(matchRef(id), { calendarMatchweek }); },
        removeMatch(id) { tx.delete(matchRef(id)); },
        createMatch(id, data) { tx.create(matchRef(id), { ...data, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }); },
      });
    }),
  };
  return applyCalendarReorganization(store, uid, input);
}
