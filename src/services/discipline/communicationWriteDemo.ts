import { FieldValue, type Firestore, type DocumentData, type Timestamp, type Transaction } from "firebase-admin/firestore";
import { assertCommunicationDemo, assertCommunicationLocalUiShadowAbsent, assertCommunicationOperational } from "./communicationDemoEnvironment";
import { operationalSeasonIdentityAllowed, productionPlayerCompetitionMatches, productionSeasonCompetitionId, type OperationalMode } from "../operations/productionOperationalEnvironment";
import { communicationDocumentId, parseCommunicationTarget, type CommunicationSnapshot, type CommunicationTarget } from "./communicationDemoContract";
import { planFinalStageCommunication } from "./finalStageCommunicationPlan";
import { prepareShadowIndex, stageShadowIndex } from "../player/playerMergeShadowIndex";

import { createDisciplinaryPublicationSyncService } from "./disciplinaryPublicationSyncCore";
import { mapDisciplinarySuspension } from "./DisciplinaryFirestoreCodec";
import type { OfficialCommunication } from "../../types/OfficialCommunication";

const fields = ["judgeSanctions", "directRedSanctions", "accumulationSanctions", "warnings"] as const;
type Request = CommunicationTarget & { action: "draft" | "unpublish" | "publish" | "generate"; expectedVersion: string | null; content?: DocumentData };
export function communicationVersion(value: Timestamp | undefined): string | null {
  return value ? `${value.seconds}:${value.nanoseconds}` : null;
}

function communicationRef(db: Firestore, target: CommunicationTarget) {
  const { seasonId, week, phase } = parseCommunicationTarget(target);
  return db.collection(phase === "regular" ? "officialCommunications" : "finalStageOfficialCommunications")
    .doc(`${seasonId}-${phase === "regular" ? "mw" : "fs"}${week}`);
}
function assertOperationalSeason(season: DocumentData | undefined, phase: CommunicationTarget["phase"], write: boolean, mode: OperationalMode) {
  if (!season || !operationalSeasonIdentityAllowed(mode, season.synthetic) || (write && (!["draft", "active"].includes(season.status) ||
      (phase === "regular" ? season.regularSeasonClosed === true : season.finalStageClosed === true)))) throw new Error("COMM_SEASON");
}
function dateValue(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "toDate" in value && typeof value.toDate === "function") return (value.toDate() as Date).toISOString();
  return undefined;
}
// Document contents and the full Firestore updateTime come from the same snapshot.
export async function readCommunicationDemo(db: Firestore, target: CommunicationTarget, actorUid?: string): Promise<CommunicationSnapshot> {
  assertCommunicationDemo(db);
  return readCommunication(db, target, "demo", actorUid);
}
export async function readCommunicationOperational(db: Firestore, target: CommunicationTarget, actorUid: string): Promise<CommunicationSnapshot> {
  if (typeof actorUid !== "string" || !communicationDocumentId.test(actorUid)) throw new Error("FORBIDDEN");
  return readCommunication(db, target, assertCommunicationOperational(db), actorUid);
}
async function readCommunication(db: Firestore, target: CommunicationTarget, mode: OperationalMode, actorUid?: string): Promise<CommunicationSnapshot> {
  const ref = communicationRef(db, target);
  return db.runTransaction(async tx => {
    const [season, existing] = await Promise.all([tx.get(db.doc(`seasons/${target.seasonId}`)), tx.get(ref)]);
    if (actorUid !== undefined && (await tx.get(db.collection("admins").doc(actorUid))).get("active") !== true) throw new Error("FORBIDDEN");
    assertOperationalSeason(season.data(), target.phase, false, mode);
    const data = existing.data();
    if (!data) return { version: null, communication: null };
    if (data.seasonId !== target.seasonId || (target.phase === "regular" ? data.matchweek !== target.week : data.finalStageWeek !== target.week) ||
        (mode === "production" && data.id !== undefined && data.id !== ref.id)) throw new Error("COMM_IDENTITY");
    return { version: communicationVersion(existing.updateTime), communication: {
      id: ref.id, seasonId: target.seasonId, ...(target.phase === "regular" ? { matchweek: target.week } : { phase: "finalStage", finalStageWeek: target.week, roundSlug: `fs${target.week}` }),
      title: data.title, judgeSanctions: data.judgeSanctions, directRedSanctions: data.directRedSanctions,
      accumulationSanctions: data.accumulationSanctions, warnings: data.warnings, clubFines: data.clubFines,
      status: data.status, createdAt: dateValue(data.createdAt), updatedAt: dateValue(data.updatedAt), publishedAt: dateValue(data.publishedAt),
    } };
  });
}

// Regular publication and Final Stage generation retain their atomic transaction.
// Production never initializes or writes the demo-only Shadow Index.
export async function writeCommunicationDemo(db: Firestore, request: Request, actorUid?: string): Promise<string> {
  assertCommunicationDemo(db);
  return writeCommunication(db, request, "demo", actorUid);
}
export async function writeCommunicationOperational(db: Firestore, request: Request, actorUid: string): Promise<string> {
  if (typeof actorUid !== "string" || !communicationDocumentId.test(actorUid)) throw new Error("FORBIDDEN");
  return writeCommunication(db, request, assertCommunicationOperational(db), actorUid);
}
async function writeCommunication(db: Firestore, request: Request, mode: OperationalMode, actorUid?: string): Promise<string> {
  const { seasonId, week, phase, action, expectedVersion, content } = request;
  const ref = communicationRef(db, request);
  const id = ref.id;
  if (!["draft", "unpublish", "publish", "generate"].includes(action) ||
      (action === "generate" && (phase !== "finalStage" || content !== undefined)) ||
      (action === "publish" && phase === "finalStage" && content !== undefined)) throw new Error("COMM_INVALID");
  return db.runTransaction(async tx => {
    const [lock, season, existing] = await Promise.all([
      tx.get(db.doc("playerMergeLocks/global")), tx.get(db.doc(`seasons/${seasonId}`)), tx.get(ref),
    ]);
    if (actorUid !== undefined && (await tx.get(db.collection("admins").doc(actorUid))).get("active") !== true) throw new Error("FORBIDDEN");
    if (lock.exists) throw new Error("COMM_BUSY");
    assertOperationalSeason(season.data(), phase, true, mode);
    const competitionId = mode === "production" ? productionSeasonCompetitionId(season.get("competitionId")) : undefined;
    await assertCommunicationLocalUiShadowAbsent(db, tx, mode);
    if (communicationVersion(existing.updateTime) !== expectedVersion) throw new Error("COMM_STALE");
    const before = existing.data();
    let after: DocumentData;
    const changes: { path: string; after: DocumentData }[] = [];
    if (action === "unpublish") {
      if (!before || before.status !== "published") throw new Error("COMM_NOT_PUBLISHED");
      if (mode === "production" && ((before.id !== undefined && before.id !== id) || before.seasonId !== seasonId ||
          (phase === "regular" ? before.matchweek !== week : before.finalStageWeek !== week))) throw new Error("COMM_IDENTITY");
      // Retraction does not introduce or change any historical reference.
      after = { ...before, status: "draft", publishedAt: null, updatedAt: FieldValue.serverTimestamp() };
    } else {
      if (action === "publish" && (!before || before.status !== "draft" ||
          (before.id !== undefined && before.id !== id) || before.seasonId !== seasonId ||
          (phase === "regular" ? before.matchweek !== week : before.finalStageWeek !== week))) throw new Error("COMM_DRAFT_REQUIRED");
      if (before?.status === "published") throw new Error("COMM_PUBLISHED");
      if (before && (before.id !== undefined && before.id !== id || before.seasonId !== seasonId ||
          (phase === "regular" ? before.matchweek !== week : before.finalStageWeek !== week))) throw new Error("COMM_IDENTITY");
      const generation = action === "generate" ? await planFinalStageCommunication(db, tx, seasonId, week, before) : undefined;
      if (generation) changes.push(...generation.changes);
      const payload = generation?.content ?? (action === "publish" ? content ?? before : content);
      if (!payload || typeof payload.title !== "string" || !Array.isArray(payload.clubFines)) throw new Error("COMM_INVALID");
      const ids = new Set<string>(generation?.playerIds ?? []);
      const arrays: DocumentData = {};
      for (const field of fields) {
        const rows: unknown = payload[field];
        if (!Array.isArray(rows) || rows.length > 200) throw new Error("COMM_INVALID");
        arrays[field] = rows.map(row => {
          if (!row || typeof row.playerId !== "string" || !communicationDocumentId.test(row.playerId)) throw new Error("COMM_INVALID");
          ids.add(row.playerId);
          return row;
        });
      }
      if (ids.size > 200) throw new Error("COMM_LIMIT");
      if ([...ids].some(playerId => !communicationDocumentId.test(playerId))) throw new Error("COMM_PLAYER_UNAVAILABLE");
      if (ids.size) {
        const refs = [...ids].flatMap(playerId => [db.doc(`players/${playerId}`), db.doc(`playerMergeTombstones/${playerId}`)]);
        const snapshots = await tx.getAll(...refs);
        for (let i = 0; i < snapshots.length; i += 2) {
          if (!snapshots[i].exists || snapshots[i + 1].exists) throw new Error("COMM_PLAYER_UNAVAILABLE");
          if (competitionId !== undefined && !productionPlayerCompetitionMatches(snapshots[i].get("competitionId"), competitionId))
            throw new Error("COMM_PLAYER_COMPETITION_MISMATCH");
        }
      }
      after = { ...before, ...arrays, id, seasonId, title: payload.title, clubFines: payload.clubFines,
        ...(phase === "regular" ? { matchweek: week } : { phase, finalStageWeek: week, roundSlug: `fs${week}` }),
        status: "draft", createdAt: before?.createdAt ?? FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(), publishedAt: null };
      if (action === "publish") {
        after.status = "published";
        after.publishedAt = FieldValue.serverTimestamp();
        if (phase === "regular") changes.push(...await planSuspensions(db, tx, after as OfficialCommunication, competitionId));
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
async function planSuspensions(db: Firestore, tx: Transaction, communication: OfficialCommunication, competitionId?: string) {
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
            : !Number.isSafeInteger(existing.sourceMatchweek) || existing.sourceMatchweek < 1 || existing.sourceMatchweek > communication.matchweek))) throw new Error("COMM_SUSPENSION_IDENTITY");
    }
  }
  const validateExisting = (data: DocumentData) => {
    if (typeof data.playerId !== "string" || !communicationDocumentId.test(data.playerId) || !Number.isSafeInteger(data.servedMatches) || data.servedMatches < 0 ||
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
      if (existing.reason !== "sportsJudge") {
        if (existing.status !== "active" || existing.remainingMatches < 1 || existing.totalMatches !== existing.servedMatches + existing.remainingMatches)
          throw new Error("COMM_SUSPENSION_INACTIVE");
        const history = existing.servedMatchweeks ?? [];
        if (!Array.isArray(history) || history.length !== existing.servedMatches || new Set(history).size !== history.length ||
            history.some((week: unknown) => typeof week !== "number" || !Number.isSafeInteger(week) || week <= existing.sourceMatchweek || week > communication.matchweek))
          throw new Error("COMM_SUSPENSION_HISTORY_INCOMPLETE");
      }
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
      if (competitionId !== undefined && !productionPlayerCompetitionMatches(players[i].get("competitionId"), competitionId))
        throw new Error("COMM_PLAYER_COMPETITION_MISMATCH");
    }
  }
  return [...changes].map(([id, after]) => ({ path: collection.doc(id).path, after }));
}
