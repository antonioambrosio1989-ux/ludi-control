import { FieldValue, type Firestore, type DocumentData, type Timestamp } from "firebase-admin/firestore";
import { canApplyMergeInDemo, DEMO_PROJECT } from "../player/playerMergeSafety";
import { prepareShadowIndex, stageShadowIndex } from "../player/playerMergeShadowIndex";

const fields = ["judgeSanctions", "directRedSanctions", "accumulationSanctions", "warnings"] as const;
const syntheticId = /^r44comm-[A-Za-z0-9_-]{1,120}$/;
type Request = { seasonId: string; week: number; phase: "regular" | "finalStage";
  action: "draft" | "unpublish"; expectedVersion: string | null; content?: DocumentData };
export function communicationVersion(value: Timestamp | undefined): string | null {
  return value ? `${value.seconds}:${value.nanoseconds}` : null;
}

// Emulator-only candidate. Publication is intentionally excluded until suspension
// synchronization can participate in the same transaction. No route or UI caller.
export async function writeCommunicationDemo(db: Firestore, request: Request): Promise<string> {
  if (!canApplyMergeInDemo(process.env, String(Reflect.get(db, "projectId"))) ||
      process.env.GCLOUD_PROJECT !== DEMO_PROJECT || process.env.FIREBASE_ADMIN_PROJECT_ID !== DEMO_PROJECT ||
      !/^127\.0\.0\.1:\d+$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST ?? "")) throw new Error("COMM_DEMO_ONLY");
  const { seasonId, week, phase, action, expectedVersion, content } = request;
  if (!syntheticId.test(seasonId) || !Number.isSafeInteger(week) || week < 1 || week > 1000 ||
      !["regular", "finalStage"].includes(phase) || !["draft", "unpublish"].includes(action)) throw new Error("COMM_INVALID");
  const id = `${seasonId}-${phase === "regular" ? "mw" : "fs"}${week}`;
  const ref = db.collection(phase === "regular" ? "officialCommunications" : "finalStageOfficialCommunications").doc(id);
  return db.runTransaction(async tx => {
    const [lock, season, existing] = await Promise.all([
      tx.get(db.doc("playerMergeLocks/global")), tx.get(db.doc(`seasons/${seasonId}`)), tx.get(ref),
    ]);
    if (lock.exists) throw new Error("COMM_BUSY");
    if (season.get("synthetic") !== true || !["draft", "active"].includes(season.get("status"))) throw new Error("COMM_SEASON");
    if (communicationVersion(existing.updateTime) !== expectedVersion) throw new Error("COMM_STALE");
    const before = existing.data();
    let after: DocumentData;
    if (action === "unpublish") {
      if (!before || before.status !== "published") throw new Error("COMM_NOT_PUBLISHED");
      // Retraction does not introduce or change any historical reference.
      after = { ...before, status: "draft", publishedAt: null, updatedAt: FieldValue.serverTimestamp() };
    } else {
      if (before?.status === "published") throw new Error("COMM_PUBLISHED");
      if (!content || typeof content.title !== "string" || !Array.isArray(content.clubFines)) throw new Error("COMM_INVALID");
      const ids = new Set<string>();
      const arrays: DocumentData = {};
      for (const field of fields) {
        const rows: unknown = content[field];
        if (!Array.isArray(rows) || rows.length > 200) throw new Error("COMM_INVALID");
        arrays[field] = rows.map(row => {
          if (!row || typeof row.playerId !== "string" || !syntheticId.test(row.playerId)) throw new Error("COMM_INVALID");
          ids.add(row.playerId);
          return row;
        });
      }
      if (ids.size > 200) throw new Error("COMM_LIMIT");
      if (ids.size) {
        const refs = [...ids].flatMap(playerId => [db.doc(`players/${playerId}`), db.doc(`playerMergeTombstones/${playerId}`)]);
        const snapshots = await tx.getAll(...refs);
        for (let i = 0; i < snapshots.length; i += 2) {
          if (!snapshots[i].exists || snapshots[i + 1].exists) throw new Error("COMM_PLAYER_UNAVAILABLE");
        }
      }
      after = { ...before, ...arrays, id, seasonId, title: content.title, clubFines: content.clubFines,
        ...(phase === "regular" ? { matchweek: week } : { phase, finalStageWeek: week, roundSlug: `fs${week}` }),
        status: "draft", createdAt: before?.createdAt ?? FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(), publishedAt: null };
    }
    const shadow = await prepareShadowIndex(db, tx);
    stageShadowIndex(db, tx, shadow, [{ path: ref.path, after }]);
    tx.set(ref, after);
    return id;
  });
}
