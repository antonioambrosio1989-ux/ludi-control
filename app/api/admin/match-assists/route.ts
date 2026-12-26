import "server-only";
import type { NextRequest } from "next/server";
import { FieldValue, type DocumentData } from "firebase-admin/firestore";
import { adminDb } from "@/src/lib/firebaseAdmin";
import { requireAdminApi } from "@/src/lib/requireAdminApi";
import { playerWriteMaintenanceResponse } from "@/src/lib/playerWriteMaintenanceResponse";
import { assertPlayerMergeUnlocked } from "@/src/services/player/playerMergeWriteGuard";
import { assertRecoveredMatchReferences } from "@/src/services/match/MatchIdentityRecovery";
import { assertSeasonMatchReportReferencesAvailable } from "@/src/services/match/MatchReportPlayerMergeGuard";
import { prepareShadowIndex, stageShadowIndex } from "@/src/services/player/playerMergeShadowIndex";
import {
  inspectQuickAssistReport, planQuickAssistReview,
  type AssistMatch, type AssistReport, type AssistReviewRequest,
} from "@/src/services/match/QuickAssistReview";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const MAX_BYTES = 64 * 1024;
const MAX_ENTRIES = 500;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const id = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.trim() === v &&
  !v.includes("/") && v !== "." && v !== ".." && Buffer.byteLength(v, "utf8") <= 1500;
const int = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const keys = (v: Record<string, unknown>, allowed: string[]) => Object.keys(v).every(k => allowed.includes(k));
function reply(data: object, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}
const messages: Record<string, string> = {
  STALE_MATCH: "Partita o stagione cambiata. Aggiorna la pagina.",
  STALE_VERSION: "Tabellino modificato da un'altra operazione. Riapri gli assist.",
  INVALID_VERSION: "Versione del tabellino non valida.",
  SEASON_CLOSED: "Stagione non attiva: modifica non consentita.",
  ARCHIVE_BUSY: "Archivio storico in lavorazione. Riprova dopo la conclusione.",
  REPORT_NOT_ELIGIBLE: "Solo i tabellini pubblicati di partite disputate sono modificabili.",
  PUBLICATION_BUSY: "Elaborazione del tabellino o della stagione non conclusa.",
  INDIVIDUAL_SEASON_ARCHIVED: "Il tabellino contiene un giocatore archiviato in questa stagione. Ricarica il tabellino.",
  STALE_REPORT_PLAYER: "Riferimenti giocatori modificati. Verifica il tabellino.",
  REPORT_TOO_LARGE: "Troppi riferimenti giocatori nel tabellino.",
  VERSION_EXISTS: "La prossima versione esiste già. Verifica lo storico.",
  INVALID_REVIEW_STATE: "Stato di revisione non valido.",
  INVALID_ASSIST_ENTRIES: "Inserisci un numero intero non negativo per ogni giocatore presente.",
  LINKED_ASSIST_CONFLICT: "Un assist è già associato a una rete. Correggilo nel tabellino completo.",
  PLAYER_ASSIST_LIMIT: "Troppi assist per il giocatore, considerando i suoi gol.",
  TEAM_ASSIST_LIMIT: "Gli assist superano le reti assistibili della squadra.",
  INVALID_ID: "Identità non valida nel tabellino.",
  INVALID_SCORE: "Risultato e reti del tabellino non coerenti.",
  INVALID_ATTENDANCE: "Presenze o prestazioni del tabellino non coerenti.",
  DUPLICATE_PLAYER: "Giocatore duplicato nel tabellino.",
  INVALID_PERFORMANCE: "Prestazioni del tabellino non coerenti.",
  DUPLICATE_GOAL: "Rete duplicata nel tabellino.",
  INVALID_GOALS: "Reti e prestazioni del tabellino non coerenti.",
  INVALID_LINKED_ASSIST: "Assist associato a una rete non coerente.",
};

export async function POST(request: NextRequest) {
  let uid: string;
  try { ({ uid } = await requireAdminApi(request, true)); }
  catch { return reply({ error: "Accesso amministratore richiesto." }, 403); }
  try {
    if (Number(request.headers.get("content-length") ?? 0) > MAX_BYTES)
      return reply({ error: "Richiesta troppo grande." }, 413);
    const raw = await request.text();
    if (Buffer.byteLength(raw, "utf8") > MAX_BYTES) return reply({ error: "Richiesta troppo grande." }, 413);
    let input: unknown;
    try { input = JSON.parse(raw); } catch { return reply({ error: "Richiesta non valida." }, 400); }
    if (!record(input)) return reply({ error: "Richiesta non valida." }, 400);
    const { action, phase, matchId, seasonId, expectedVersion, state, entries } = input;
    if ((action !== "inspect" && action !== "save") || (phase !== "regular" && phase !== "final") ||
        !id(matchId) || !id(seasonId) ||
        !keys(input, action === "inspect" ? ["action","phase","matchId","seasonId"] :
          ["action","phase","matchId","seasonId","expectedVersion","state","entries"]))
      return reply({ error: "Operazione o partita non valida." }, 400);
    let save: AssistReviewRequest | undefined;
    if (action === "save") {
      if (!int(expectedVersion) || expectedVersion < 1 ||
          (state !== "in_progress" && state !== "completed") ||
          !Array.isArray(entries) || entries.length > MAX_ENTRIES ||
          !entries.every(e => record(e) && keys(e, ["playerId", "assists"]) && id(e.playerId) && int(e.assists)))
        return reply({ error: "Dati degli assist non validi." }, 400);
      save = { expectedVersion, state, entries: entries.map(e => ({ playerId: e.playerId, assists: e.assists })) };
    }
    const matchRef = adminDb.collection(phase === "regular" ? "matches" : "finalStageMatches").doc(matchId);
    const reportRef = adminDb.collection(phase === "regular" ? "matchReports" : "finalStageMatchReports").doc(matchId);
    const seasonRef = adminDb.collection("seasons").doc(seasonId);
    const jobRef = adminDb.collection("matchPublicationJobs").doc(`${phase}_${matchId}`);
    const lockRef = adminDb.collection("matchPublicationLocks").doc(seasonId);
    const archiveRef = adminDb.doc("historicalArchiveLocks/global");

    const result = await adminDb.runTransaction(async tx => {
      // Inspect also observes the same snapshot/blockers, but never writes.
      await assertPlayerMergeUnlocked(adminDb, tx);
      const [matchSnap, reportSnap, seasonSnap, jobSnap, lockSnap, archiveSnap] =
        await tx.getAll(matchRef, reportRef, seasonRef, jobRef, lockRef, archiveRef);
      // Recheck the administrator within the writing transaction.
      if (save && (await tx.get(adminDb.collection("admins").doc(uid))).get("active") !== true)
        throw new Error("ADMIN_REVOKED");
      const stored = matchSnap.data(), current = reportSnap.data();
      if (!stored || stored.seasonId !== seasonId || !seasonSnap.exists) throw new Error("STALE_MATCH");
      if (seasonSnap.get("status") !== "active") throw new Error("SEASON_CLOSED");
      if (archiveSnap.exists) throw new Error("ARCHIVE_BUSY");
      if (!current || !record(current.data)) throw new Error("REPORT_NOT_ELIGIBLE");
      if (lockSnap.exists && (!int(lockSnap.get("expiresAtMs")) || lockSnap.get("expiresAtMs") > Date.now()))
        throw new Error("PUBLICATION_BUSY");
      const job = jobSnap.data();
      if (job && (job.status !== "completed" || job.version !== current.version ||
          job.phase !== phase || job.matchId !== matchId || job.seasonId !== seasonId))
        throw new Error("PUBLICATION_BUSY");

      const match = { ...stored, id: matchId } as AssistMatch;
      const report = current as AssistReport;
      const preview = inspectQuickAssistReport(match, report);
      if (!save) return { ok: true, ...preview };

      const plan = planQuickAssistReview(match, report, save);
      assertRecoveredMatchReferences(current, plan.data, save.expectedVersion);
      await assertSeasonMatchReportReferencesAvailable(adminDb, tx, seasonId, plan.data);
      if (plan.noChange) return { ok: true, version: plan.version, state: plan.assistReview.state, changedPlayers: 0 };
      const previousRef = reportRef.collection("versions").doc(String(report.version));
      const versionRef = reportRef.collection("versions").doc(String(plan.version));
      const [previousSnap, versionSnap] = await tx.getAll(previousRef, versionRef);
      if (versionSnap.exists) throw new Error("VERSION_EXISTS");
      const stamp = FieldValue.serverTimestamp();
      // Keep original publication date and status: this is a correction, not a publication.
      const publishedAt = current.publishedAt ?? null;
      const previous = { matchId, seasonId, version: report.version, data: report.data,
        publishedAt, revisionKind: "assist-baseline", capturedAt: stamp };
      const historical = { matchId, seasonId, version: plan.version, data: plan.data,
        publishedAt, revisionKind: "assists", assistReview: plan.assistReview,
        revisedBy: uid, revisedAt: stamp };
      const update = { data: plan.data, version: plan.version, assistReview: plan.assistReview, updatedAt: stamp };
      const jobUpdate = { version: plan.version, updatedAt: stamp };
      const changes: { path: string; after: DocumentData }[] = [
        { path: reportRef.path, after: { ...current, ...update } },
        { path: versionRef.path, after: historical },
      ];
      if (!previousSnap.exists) changes.push({ path: previousRef.path, after: previous });
      if (job) changes.push({ path: jobRef.path, after: { ...job, ...jobUpdate } });
      const shadow = await prepareShadowIndex(adminDb, tx);
      stageShadowIndex(adminDb, tx, shadow, changes);
      if (!previousSnap.exists) tx.create(previousRef, previous);
      tx.create(versionRef, historical);
      tx.update(reportRef, update);
      if (job) tx.update(jobRef, jobUpdate); // never restart publication processing
      return { ok: true, version: plan.version, state: plan.assistReview.state, changedPlayers: plan.changedPlayers };
    });
    return reply(result);
  } catch (error) {
    const busy = playerWriteMaintenanceResponse(error);
    if (busy) return busy;
    const code = error instanceof Error ? error.message : "";
    if (code === "ADMIN_REVOKED") return reply({ error: "Accesso amministratore richiesto." }, 403);
    if (Object.prototype.hasOwnProperty.call(messages, code)) return reply({ code, error: messages[code] }, 409);
    console.error("Quick assist review refused", error);
    return reply({ error: "Impossibile elaborare gli assist. Aggiorna lo stato prima di riprovare." }, 500);
  }
}
