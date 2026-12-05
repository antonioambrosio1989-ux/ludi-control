import { hasCompleteServingHistory } from "./communicationHistory";
import { isDeepStrictEqual } from "node:util";
import { FieldValue, type DocumentData, type Firestore, type Transaction } from "firebase-admin/firestore";
import { communicationDocumentId, parseCommunicationContent } from "./communicationDemoContract";
import { mapDisciplinaryRecord, mapDisciplinarySuspension, getDisciplinaryRecordDocumentId } from "./DisciplinaryFirestoreCodec";
import { createDisciplinarySuspensionService, type SuspensionServingRepository } from "./disciplinarySuspensionCore";
import { createFinalStageDisciplinaryCommunicationService, type FinalStageDisciplineRepository } from "./finalStageDisciplineCore";
import { MatchweekDisciplineExtraction, type PublishedMatchReportForDiscipline } from "./matchweekDisciplineExtraction";

export type CommunicationChange = { path: string; after: DocumentData };
const clean = (data: DocumentData): DocumentData => Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined));
const id = (value: unknown): value is string => typeof value === "string" && communicationDocumentId.test(value);
const player = (value: unknown): value is string => typeof value === "string" && communicationDocumentId.test(value);
const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const stringArray = (value: unknown): boolean => value === undefined || (Array.isArray(value) && value.every(id) && new Set(value).size === value.length);
const weekArray = (value: unknown): boolean => value === undefined || (Array.isArray(value) && value.every(v => count(v) && v > 0) && new Set(value).size === value.length);

function validateRecord(data: DocumentData, documentId: string, seasonId: string): void {
  if (data.seasonId !== seasonId || !player(data.playerId) || !id(data.teamId) ||
    documentId !== getDisciplinaryRecordDocumentId({ seasonId, playerId: data.playerId }) ||
    typeof data.playerName !== "string" || typeof data.teamName !== "string" ||
    !count(data.seasonYellowCards) || !count(data.currentYellowCycle) || !count(data.directRedCards) ||
    !Array.isArray(data.activeSuspensionIds) || !stringArray(data.activeSuspensionIds) || !stringArray(data.processedSourceMatchIds) ||
    (data.lastProcessedMatchweek !== undefined && (!count(data.lastProcessedMatchweek) || data.lastProcessedMatchweek < 1))) throw new Error("COMM_FS_RECORD_INVALID");
}
function validateSuspension(data: DocumentData, seasonId: string, finalStageMatchIds: ReadonlySet<string>): void {
  if (data.seasonId !== seasonId || !player(data.playerId) || !id(data.teamId) ||
    typeof data.playerName !== "string" || typeof data.teamName !== "string" ||
    !["directRed", "yellowAccumulation", "sportsJudge"].includes(data.reason) ||
    !["active", "completed", "cancelled"].includes(data.status) ||
    !count(data.totalMatches) || data.totalMatches < 1 || !count(data.servedMatches) || !count(data.remainingMatches) ||
    data.servedMatches > data.totalMatches || (data.status !== "cancelled" && data.totalMatches !== data.servedMatches + data.remainingMatches) ||
    (data.status === "active" && data.remainingMatches < 1) || (data.status !== "active" && data.remainingMatches !== 0) ||
    !stringArray(data.servedMatchIds) || !weekArray(data.servedMatchweeks) ||
    (data.sourceMatchId !== undefined && !id(data.sourceMatchId)) ||
    (data.sourceMatchweek !== undefined && (!count(data.sourceMatchweek) || data.sourceMatchweek < 1))) throw new Error("COMM_FS_SUSPENSION_INVALID");
  // Without enough serving history, we cannot prove per-match idempotence.
  if (data.status === "active" && data.servedMatches > 0 &&
      !hasCompleteServingHistory(data.servedMatches, data.servedMatchIds ?? [], data.servedMatchweeks ?? [], finalStageMatchIds))
    throw new Error("COMM_FS_HISTORY_INCOMPLETE");
}

type Match = { id: string; week: number; homeTeamId: string; awayTeamId: string; status: string; date: string; time: string };
function matchRow(documentId: string, data: DocumentData): Match {
  // New synthetic fixtures must have a stable, explicit FS week. Do not infer
  // historical weeks from dates in a mutation path.
  if (!id(documentId) || !count(data.finalStageWeek) || data.finalStageWeek < 1 ||
      !id(data.homeTeamId) || !id(data.awayTeamId) || data.homeTeamId === data.awayTeamId ||
      typeof data.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(data.date) ||
      typeof data.time !== "string" || !/^\d{2}:\d{2}$/.test(data.time) ||
      !["scheduled", "live", "played", "finished", "postponed", "cancelled", "walkover"].includes(data.status)) throw new Error("COMM_FS_MATCH_INVALID");
  return { id: documentId, week: data.finalStageWeek, homeTeamId: data.homeTeamId, awayTeamId: data.awayTeamId, status: data.status, date: data.date, time: data.time };
}
const played = (match: Match) => match.status === "played" || match.status === "walkover";
const order = (match: Match) => `${match.date} ${match.time}`;

// Read authoritative match/report/discipline snapshots in the same transaction.
// Client-provided players, cards or suspension deltas are never accepted.
export async function planFinalStageCommunication(db: Firestore, tx: Transaction, seasonId: string, week: number, before?: DocumentData) {
  const [matchSnap, recordSnap, suspensionSnap] = await Promise.all([
    tx.get(db.collection("finalStageMatches").where("seasonId", "==", seasonId).limit(501)),
    tx.get(db.collection("disciplinaryRecords").where("seasonId", "==", seasonId).limit(2001)),
    tx.get(db.collection("disciplinarySuspensions").where("seasonId", "==", seasonId).limit(2001)),
  ]);
  if (matchSnap.size > 500 || recordSnap.size > 2000 || suspensionSnap.size > 2000) throw new Error("COMM_FS_SCAN_LIMIT");
  const matches = matchSnap.docs.map(doc => matchRow(doc.id, doc.data()));
  const finalStageMatchIds = new Set(matches.map(match => match.id));
  const current = matches.filter(match => match.week === week).sort((a, b) => order(a).localeCompare(order(b)) || a.id.localeCompare(b.id));
  if (!current.length) throw new Error("COMM_FS_WEEK_MISSING");
  // No replay of older rounds after a later round has started/been played.
  if (matches.some(match => match.week > week && ["live", "played", "finished", "walkover"].includes(match.status))) throw new Error("COMM_FS_HISTORICAL");
  if (current.some(match => match.status === "live" || match.status === "finished")) throw new Error("COMM_FS_MATCH_UNFINALIZED");
  const currentPlayed = current.filter(played);
  if (currentPlayed.length > 50) throw new Error("COMM_FS_MATCH_LIMIT");
  const reportSnapshots = current.length ? await tx.getAll(...current.map(match => db.doc(`finalStageMatchReports/${match.id}`))) : [];
  const reports: PublishedMatchReportForDiscipline[] = [];
  for (let i = 0; i < current.length; i++) {
    const match = current[i], snap = reportSnapshots[i];
    const data = snap.data();
    if (!data || data.status !== "published") {
      if (match.status === "played") throw new Error("COMM_FS_REPORT_REQUIRED");
      continue;
    }
    if (!played(match) || data.matchId !== match.id || (data.seasonId !== undefined && data.seasonId !== seasonId)) throw new Error("COMM_FS_REPORT_INVALID");
    const performances = data.data?.performances ?? {};
    if (typeof performances !== "object" || performances === null || Array.isArray(performances) || Object.keys(performances).length > 150) throw new Error("COMM_FS_REPORT_INVALID");
    const rows = Object.values(performances).map(value => {
      if (!value || typeof value !== "object") throw new Error("COMM_FS_REPORT_INVALID");
      const p = value as Record<string, unknown>;
      if (!player(p.playerId) || !id(p.teamId) || ![match.homeTeamId, match.awayTeamId].includes(p.teamId) ||
        [p.yellowCards, p.redCards, p.directRedCards].some(v => v !== undefined && (!count(v) || v > 2))) throw new Error("COMM_FS_REPORT_INVALID");
      return { playerId: p.playerId, teamId: p.teamId, yellowCards: (p.yellowCards ?? 0) as number,
        redCards: (p.redCards ?? 0) as number, directRedCards: (p.directRedCards ?? 0) as number };
    });
    reports.push({ id: match.id, seasonId, matchweek: week, status: "published", isPublished: true, performances: rows, events: [] });
  }
  const extracted = MatchweekDisciplineExtraction.extract({ seasonId, matchweek: week, reports });
  const playerIds = [...new Set(extracted.map(row => row.playerId))];
  const teamIds = [...new Set(extracted.map(row => row.teamId))];
  if (playerIds.length > 200 || teamIds.length > 100) throw new Error("COMM_FS_PLAYER_LIMIT");
  const playerDocs = playerIds.length ? await tx.getAll(...playerIds.map(v => db.doc(`players/${v}`))) : [];
  const teamDocs = teamIds.length ? await tx.getAll(...teamIds.map(v => db.doc(`teams/${v}`))) : [];
  const names = new Map<string, string>();
  for (const doc of playerDocs) {
    const data = doc.data();
    if (!data || typeof data.firstName !== "string" || typeof data.lastName !== "string" || !`${data.firstName} ${data.lastName}`.trim()) throw new Error("COMM_PLAYER_UNAVAILABLE");
    names.set(doc.id, `${data.firstName} ${data.lastName}`.trim());
  }
  const teams = new Map<string, string>();
  for (const doc of teamDocs) {
    const name: unknown = doc.get("name");
    if (typeof name !== "string" || !name.trim()) throw new Error("COMM_FS_TEAM_UNAVAILABLE");
    teams.set(doc.id, name);
  }
  const players = extracted.map(row => ({ ...row, playerName: names.get(row.playerId)!, teamName: teams.get(row.teamId)! }));
  const records = new Map(recordSnap.docs.map(doc => [doc.id, doc.data()]));
  const suspensions = new Map(suspensionSnap.docs.map(doc => [doc.id, doc.data()]));
  for (const [key, data] of records) validateRecord(data, key, seasonId);
  for (const [key, data] of suspensions) {
    if (!id(key)) throw new Error("COMM_FS_SUSPENSION_INVALID");
    validateSuspension(data, seasonId, finalStageMatchIds);
  }
  const changes = new Map<string, DocumentData>();
  const matchById = new Map(matches.map(match => [match.id, match]));
  let servingMatch: Match | undefined;
  const checkSeason = (requested: string) => { if (requested !== seasonId) throw new Error("COMM_FS_SEASON_MISMATCH"); };
  const repository: SuspensionServingRepository & FinalStageDisciplineRepository = {
    async getRecordsBySeason(requested) {
      checkSeason(requested);
      return [...records].map(([key, data]) => mapDisciplinaryRecord(key, data));
    },
    async getSuspensionsBySeason(requested) {
      checkSeason(requested);
      return [...suspensions].map(([key, data]) => mapDisciplinarySuspension(key, data));
    },
    async getActiveSuspensionsBySeason(requested) {
      checkSeason(requested);
      return [...suspensions].filter(([, data]) => {
        if (data.status !== "active") return false;
        // Do not serve a suspension in a match that predates its Final Stage source.
        const source = data.sourceMatchId ? matchById.get(data.sourceMatchId) : undefined;
        if (!servingMatch) return true;
        if (!source && data.reason !== "sportsJudge" && data.sourceMatchweek === undefined) throw new Error("COMM_FS_HISTORY_INCOMPLETE");
        return !source || (source.week <= servingMatch.week && order(source) < order(servingMatch));
      }).map(([key, data]) => mapDisciplinarySuspension(key, data));
    },
    async upsertRecord(record) {
      checkSeason(record.seasonId);
      const key = getDisciplinaryRecordDocumentId({ seasonId, playerId: record.playerId });
      const previous = records.get(key);
      const patch = clean(record);
      if (previous && Object.entries(patch).every(([field, value]) => isDeepStrictEqual(previous[field], value))) return;
      // Do not overwrite a document belonging to another season through an ID collision.
      if (!previous && (await tx.get(db.doc(`disciplinaryRecords/${key}`))).exists) throw new Error("COMM_FS_RECORD_COLLISION");
      const after = { ...previous, ...patch, createdAt: previous?.createdAt ?? FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() };
      validateRecord(after, key, seasonId);
      records.set(key, after); changes.set(`disciplinaryRecords/${key}`, after);
    },
    async createSuspension(suspension) {
      checkSeason(suspension.seasonId);
      const ref = db.collection("disciplinarySuspensions").doc();
      if (suspensions.has(ref.id) || (await tx.get(ref)).exists) throw new Error("COMM_FS_SUSPENSION_COLLISION");
      const after = { ...clean(suspension), createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(), completedAt: null };
      validateSuspension(after, seasonId, finalStageMatchIds);
      suspensions.set(ref.id, after); changes.set(ref.path, after);
      return ref.id;
    },
    async updateSuspension(key, data) {
      const previous = suspensions.get(key);
      if (!previous || previous.status !== "active") throw new Error("COMM_FS_SUSPENSION_INVALID");
      const after = { ...previous, ...clean(data), updatedAt: FieldValue.serverTimestamp(), ...(data.status === "completed" ? { completedAt: FieldValue.serverTimestamp() } : {}) };
      validateSuspension(after, seasonId, finalStageMatchIds);
      suspensions.set(key, after); changes.set(`disciplinarySuspensions/${key}`, after);
    },
  };
  const serving = createDisciplinarySuspensionService(repository);
  for (const match of currentPlayed) {
    servingMatch = match;
    await serving.serveForMatch({ seasonId, matchId: match.id, playedTeamIds: [match.homeTeamId, match.awayTeamId] });
  }
  servingMatch = undefined;
  const generator = createFinalStageDisciplinaryCommunicationService(repository);
  const result = await generator.generateDraft({ seasonId, finalStageWeek: week, players,
    judgeSanctions: before?.judgeSanctions ?? [], clubFines: before?.clubFines ?? [] });
  const content = parseCommunicationContent(result.communication);
  const changesList: CommunicationChange[] = [...changes].map(([path, after]) => ({ path, after }));
  if (changesList.length >= 150) throw new Error("COMM_WRITE_LIMIT");
  return { content, changes: changesList, playerIds: [...new Set([...playerIds, ...changesList.map(change => change.after.playerId as string)])] };
}
