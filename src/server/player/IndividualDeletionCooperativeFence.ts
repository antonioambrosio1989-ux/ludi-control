/** FINAL7 A2: cooperative application barrier. The demo entrypoint is not
 * reachable from the production API. It deliberately does not enable M04.
 * The legacy ledger is never changed here. A privileged bypass is outside
 * the guarantee of this protocol.
 */
import { randomUUID } from "node:crypto";
import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { assertExclusivePlayerWriteAvailable, PLAYER_WRITE_MUTEX } from "./PlayerWriteCoordination";

export const INDIVIDUAL_LEGACY_GATE = "playerCleanupAutonomousJobs/__production_gate";

export function assertIndividualLegacyGateRetired(data: unknown): void {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw Error("A2_LEGACY_GATE_NOT_RETIRED");
  const d = data as Record<string, unknown>;
  if (Object.keys(d).sort().join(",") !== "database,enabled,kind,version" ||
      d.kind !== "cleanup-autonomous-production-v1" || d.version !== "a12" ||
      d.database !== "default" || d.enabled !== false) throw Error("A2_LEGACY_GATE_NOT_RETIRED");
}

// Exact shared lock shape retained so the existing typed atomic writer can
// include the lock's updateTime in the Commit that releases it.
export async function acquireIndividualCooperativeDemoFence(db: Firestore, actor: string, action: "archive" | "restore") {
  const e = process.env;
  const project = "demo-ludi-individual-m04e2b2";
  if (e.NODE_ENV !== "test" || e.LUDI_M04E4B_ISOLATED !== "1" ||
      e.LUDI_M04E3B_ISOLATED !== "1" || e.LUDI_M04E2B2_ISOLATED !== "1" ||
      e.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:18780" ||
      e.GCLOUD_PROJECT !== project || e.GOOGLE_CLOUD_PROJECT !== project ||
      e.FIREBASE_ADMIN_PROJECT_ID !== project || e.NEXT_PUBLIC_FIREBASE_PROJECT_ID !== project ||
      Reflect.get(db,"projectId") !== project ||
      !["default","(default)"].includes(String(Reflect.get(db,"databaseId"))) ||
      e.VERCEL || e.VERCEL_ENV || e.K_SERVICE || e.CLOUD_RUN_JOB ||
      e.GOOGLE_APPLICATION_CREDENTIALS || e.FIREBASE_AUTH_EMULATOR_HOST) throw Error("A2_DEMO_ONLY");
  return acquire(db,actor,action);
}

export async function acquireIndividualProductionFence(db:Firestore,actor:string,action:"archive"|"restore"){
  const e=process.env;
  if(e.NODE_ENV!=="production"||e.VERCEL!=="1"||e.VERCEL_ENV!=="production"||
     e.LUDI_INDIVIDUAL_DELETION_ENABLED!=="final9"||e.LUDI_INDIVIDUAL_FENCE_APPROVED!=="a2-final9"||
     e.LUDI_LEGACY_CLEANUP_RETIRED!=="1"||e.FIRESTORE_EMULATOR_HOST||e.FIREBASE_AUTH_EMULATOR_HOST||
     Reflect.get(db,"projectId")!=="ludi-os"||Reflect.get(db,"databaseId")!=="default")throw Error("F9_DISABLED");
  return acquire(db,actor,action);
}
async function acquire(db:Firestore,actor:string,action:"archive"|"restore"){
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(actor) || !["archive","restore"].includes(action)) throw Error("A2_INVALID_REQUEST");
  const token = randomUUID();
  await db.runTransaction(async tx => {
    // All reads are dependencies of the same transaction that creates the
    // mutex: existing writers can neither start nor finish past this boundary
    // without their own transactional guard or outstanding lease.
    await assertExclusivePlayerWriteAvailable(db, tx);
    const gate = await tx.get(db.doc(INDIVIDUAL_LEGACY_GATE));
    assertIndividualLegacyGateRetired(gate.data());
    const admin = await tx.get(db.doc("admins/" + actor));
    if (admin.get("active") !== true) throw Error("A2_ADMIN_REVOKED");
    tx.create(db.doc(PLAYER_WRITE_MUTEX), { token, action, acquiredAt: FieldValue.serverTimestamp() });
  });
  // No TTL, no finally-unlock, no retry of an ambiguous destructive commit.
  return token;
}
