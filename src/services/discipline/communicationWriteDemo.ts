import { FieldValue, type Firestore, type DocumentData, type Timestamp, type Transaction } from "firebase-admin/firestore";
import { canApplyMergeInDemo, DEMO_PROJECT } from "../player/playerMergeSafety";
import { prepareShadowIndex, stageShadowIndex } from "../player/playerMergeShadowIndex";

import { createDisciplinaryPublicationSyncService } from "./disciplinaryPublicationSyncCore";
import { mapDisciplinarySuspension } from "./DisciplinaryFirestoreCodec";
import type { OfficialCommunication } from "../../types/OfficialCommunication";

const fields = ["judgeSanctions", "directRedSanctions", "accumulationSanctions", "warnings"] as const;
const syntheticId = /^r44comm-[A-Za-z0-9_-]{1,120}$/;
type Request = { seasonId: string; week: number; phase: "regular" | "finalStage";
  action: "draft" | "unpublish" | "publish"; expectedVersion: string | null; content?: DocumentData };
export function communicationVersion(value: Timestamp | undefined): string | null {
  return value ? `${value.seconds}:${value.nanoseconds}` : null;
}

// Emulator-only candidate. Publication uses a version-matched stored draft.
// No route or UI caller; no production authorization.
export async function writeCommunicationDemo(db: Firestore, request: Request): Promise<string> {
  if (!canApplyMergeInDemo(process.env, String(Reflect.get(db, "projectId"))) ||
      process.env.GCLOUD_PROJECT !== DEMO_PROJECT || process.env.FIREBASE_ADMIN_PROJECT_ID !== DEMO_PROJECT ||
      !/^127\.0\.0\.1:\d+$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST ?? "")) throw new Error("COMM_DEMO_ONLY");
  const { seasonId, week, phase, action, expectedVersion, content } = request;
  if (!syntheticId.test(seasonId) || !Number.isSafeInteger(week) || week < 1 || week > 1000 ||
      !["regular", "finalStage"].includes(phase) || !["draft", "unpublish", "publish"].includes(action)) throw new Error("COMM_INVALID");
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
    const changes: { path: string; after: DocumentData }[] = [];
    if (action === "unpublish") {
      if (!before || before.status !== "published") throw new Error("COMM_NOT_PUBLISHED");
      // Retraction does not introduce or change any historical reference.
      after = { ...before, status: "draft", publishedAt: null, updatedAt: FieldValue.serverTimestamp() };
    } else {
      if (action === "publish" && (!before || before.status !== "draft" || content !== undefined ||
          before.id !== id || before.seasonId !== seasonId ||
          (phase === "regular" ? before.matchweek !== week : before.finalStageWeek !== week))) throw new Error("COMM_DRAFT_REQUIRED");
      const payload = action === "publish" ? before : content;
      if (before?.status === "published") throw new Error("COMM_PUBLISHED");
      if (!payload || typeof payload.title !== "string" || !Array.isArray(payload.clubFines)) throw new Error("COMM_INVALID");
      const ids = new Set<string>();
      const arrays: DocumentData = {};
      for (const field of fields) {
        const rows: unknown = payload[field];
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
      after = { ...before, ...arrays, id, seasonId, title: payload.title, clubFines: payload.clubFines,
        ...(phase === "regular" ? { matchweek: week } : { phase, finalStageWeek: week, roundSlug: `fs${week}` }),
        status: "draft", createdAt: before?.createdAt ?? FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(), publishedAt: null };
      if (action === "publish") {
        after.status = "published";
        after.publishedAt = FieldValue.serverTimestamp();
        if (phase === "regular") changes.push(...await planSuspensions(db, tx, after as OfficialCommunication));
      }
    }
    const shadow = await prepareShadowIndex(db, tx);
    changes.push({ path: ref.path, after });
    if (changes.length > 150) throw new Error("COMM_WRITE_LIMIT");
    stageShadowIndex(db, tx, shadow, changes);
    for (const change of changes) tx.set(db.doc(change.path), change.after);
    return id;
  });
}

// Compute changes using the same domain logic as the legacy UI. All reads and
// validations precede all writes, including the shadow revision.
async function planSuspensions(db: Firestore, tx: Transaction, communication: OfficialCommunication) {
  const collection = db.collection("disciplinarySuspensions");
  const snapshot = await tx.get(collection.where("seasonId", "==", communication.seasonId).limit(2001));
  if (snapshot.size > 2000) throw new Error("COMM_SUSPENSION_SCAN_LIMIT");
  const raw = new Map(snapshot.docs.map(doc => [doc.id, doc.data()]));
  const changes = new Map<string, DocumentData>();
  const planned = new Set<string>();
  for (const [rows, reason] of [[communication.directRedSanctions, "directRed"],
    [communication.accumulationSanctions, "yellowAccumulation"], [communication.judgeSanctions, "sportsJudge"]] as const) {
    for (const row of rows) {
      if (typeof row.id !== "string" || !/^[A-Za-z0-9_-]{1,180}$/.test(row.id) ||
          typeof row.teamId !== "string" || !row.teamId.trim() || typeof row.playerName !== "string" ||
          typeof row.teamName !== "string" || !Number.isSafeInteger(row.suspensionMatches) || row.suspensionMatches < 1 ||
          (row.reason !== undefined && typeof row.reason !== "string")) throw new Error("COMM_SANCTION_INVALID");
      const id = reason === "sportsJudge" ? `judge-${communication.id}-${row.id}` : row.id;
      if (planned.has(id)) throw new Error("COMM_SANCTION_DUPLICATE");
      planned.add(id);
      const existing = raw.get(id);
      if (reason !== "sportsJudge" && !existing) throw new Error("COMM_SUSPENSION_MISSING");
      if (existing && (existing.playerId !== row.playerId || existing.teamId !== row.teamId || existing.reason !== reason ||
          (reason === "sportsJudge" ? existing.sourceCommunicationId !== communication.id || existing.sourceCommunicationSanctionId !== row.id
            : existing.sourceMatchweek !== communication.matchweek))) throw new Error("COMM_SUSPENSION_IDENTITY");
    }
  }
  const validateExisting = (data: DocumentData) => {
    if (typeof data.playerId !== "string" || !syntheticId.test(data.playerId) || !Number.isSafeInteger(data.servedMatches) || data.servedMatches < 0 ||
        !Number.isSafeInteger(data.totalMatches) || !Number.isSafeInteger(data.remainingMatches) ||
        !["directRed", "yellowAccumulation", "sportsJudge"].includes(data.reason) ||
        !["active", "completed", "cancelled"].includes(data.status)) throw new Error("COMM_SUSPENSION_INVALID");
  };
  const service = createDisciplinaryPublicationSyncService({
    async getSuspensionsBySeason() { return snapshot.docs.map(doc => mapDisciplinarySuspension(doc.id, doc.data())); },
    async createSuspensionWithId(id, data) {
      if (changes.has(id) || raw.has(id) || (await tx.get(collection.doc(id))).exists) throw new Error("COMM_SUSPENSION_COLLISION");
      changes.set(id, { ...data, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(), completedAt: null });
    },
    async updateSuspension(id, data) {
      const existing = raw.get(id);
      if (!existing || changes.has(id)) throw new Error("COMM_SUSPENSION_COLLISION");
      validateExisting(existing);
      changes.set(id, { ...existing, ...Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined)),
        updatedAt: FieldValue.serverTimestamp(), ...(data.status === "completed" ? { completedAt: FieldValue.serverTimestamp() } : {}) });
    },
  });
  await service.sync({ communication });
  if (changes.size >= 150) throw new Error("COMM_WRITE_LIMIT");
  const ids = [...new Set([...changes.values()].map(data => data.playerId as string))];
  if (ids.length) {
    const refs = ids.flatMap(id => [db.doc(`players/${id}`), db.doc(`playerMergeTombstones/${id}`)]);
    const players = await tx.getAll(...refs);
    for (let i = 0; i < players.length; i += 2) {
      if (!players[i].exists || players[i + 1].exists) throw new Error("COMM_PLAYER_UNAVAILABLE");
    }
  }
  return [...changes].map(([id, after]) => ({ path: collection.doc(id).path, after }));
}
