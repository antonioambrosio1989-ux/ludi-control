import "server-only";
import type { NextRequest } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/src/lib/firebaseAdmin";
import { requireAdminApi } from "@/src/lib/requireAdminApi";
import { assertPlayerMergeUnlocked } from "@/src/services/player/playerMergeWriteGuard";
import { assertRecoveredMatchReferences } from "@/src/services/match/MatchIdentityRecovery";
import { assertSeasonMatchReportReferencesAvailable } from "@/src/services/match/MatchReportPlayerMergeGuard";
import { prepareShadowIndex, stageShadowIndex } from "@/src/services/player/playerMergeShadowIndex";
import type { MatchWizardData } from "@/src/types/MatchWizardData";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 512 * 1024;
const reportStatuses = new Set(["scheduled", "live", "finished", "played", "postponed", "cancelled", "walkover"]);
const reportKeys = new Set(["matchId", "status", "homeScore", "awayScore", "extraTimePlayed", "homePenalties", "awayPenalties", "walkoverWinnerTeamId", "homePresentPlayerIds", "awayPresentPlayerIds", "performances", "goals", "mvpPlayerId", "mvpPhotoUrl"]);
const performanceKeys = new Set(["playerId", "teamId", "status", "vote", "goals", "assists", "yellowCards", "redCards", "directRedCards", "goalsConceded"]);
const goalKeys = new Set(["id", "scorerPlayerId", "teamId", "minute", "stoppageTime", "type", "assistPlayerId"]);
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const docId = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.trim() === value && !value.includes("/") && value !== "." && value !== ".." && Buffer.byteLength(value, "utf8") <= 1500;
const scalarId = (value: unknown) => typeof value === "string" || (typeof value === "number" && Number.isFinite(value));
const optionalId = (value: unknown) => value === undefined || value === null || scalarId(value);
const scalar = (value: unknown) => value === null || typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value));
const fieldsValid = (value: Record<string, unknown>, allowed: Set<string>) => Object.entries(value).every(([key, field]) => allowed.has(key) && scalar(field));
const nonnegativeInt = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0;
function reportValid(value: unknown): value is MatchWizardData {
  if (!record(value) || !Object.keys(value).every(key => reportKeys.has(key)) ||
    !docId(value.matchId) || typeof value.status !== "string" || !reportStatuses.has(value.status) ||
    !nonnegativeInt(value.homeScore) || !nonnegativeInt(value.awayScore) ||
    !Array.isArray(value.homePresentPlayerIds) || !value.homePresentPlayerIds.every(scalarId) ||
    !Array.isArray(value.awayPresentPlayerIds) || !value.awayPresentPlayerIds.every(scalarId) ||
    !record(value.performances) || !Array.isArray(value.goals) ||
    !optionalId(value.mvpPlayerId) || !optionalId(value.walkoverWinnerTeamId) ||
    (value.mvpPhotoUrl != null && typeof value.mvpPhotoUrl !== "string") ||
    (value.extraTimePlayed != null && typeof value.extraTimePlayed !== "boolean") ||
    (value.homePenalties != null && !nonnegativeInt(value.homePenalties)) ||
    (value.awayPenalties != null && !nonnegativeInt(value.awayPenalties))) return false;
  if (!Object.values(value.performances).every(item => record(item) && fieldsValid(item, performanceKeys) && optionalId(item.playerId))) return false;
  if (!value.goals.every(item => record(item) && fieldsValid(item, goalKeys) && optionalId(item.scorerPlayerId) && optionalId(item.assistPlayerId))) return false;
  return Object.entries(value).every(([key, item]) =>
    ["homePresentPlayerIds", "awayPresentPlayerIds", "performances", "goals"].includes(key) || scalar(item));
}
function respond(data: object, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}
function currentVersion(existing: Record<string, unknown> | undefined): number {
  const raw = Number(existing?.version ?? 1);
  return Number.isSafeInteger(raw) && raw >= 1 ? raw : 1;
}
function nextVersion(existing: Record<string, unknown> | undefined): number {
  const current = currentVersion(existing);
  return existing?.status === "published" ? current + 1 : current;
}
const errors: Record<string, string> = {
  PLAYER_MERGE_BUSY: "Unione o ripristino giocatori in corso. Riprova dopo la conclusione.",
  REPORT_TOO_LARGE: "Il tabellino contiene troppi identificativi da verificare.",
  INDIVIDUAL_SEASON_ARCHIVED: "Il tabellino contiene un giocatore archiviato in questa stagione. Ricarica e correggi i riferimenti.",
  STALE_REPORT_PLAYER: "Il tabellino contiene un riferimento non valido a un giocatore unificato o archiviato. Aggiorna la pagina e correggi i riferimenti prima di salvare.",
  STALE_MATCH: "La partita o la sua stagione è cambiata. Aggiorna la pagina.",
  SEASON_CLOSED: "La stagione è conclusa e non può essere modificata.",
  LIVE_MATCH: "Termina la partita LIVE prima di pubblicare il tabellino.",
  PUBLICATION_BUSY: "È in corso un'elaborazione della stagione. Attendi e riprova.",
  STALE_VERSION: "Il tabellino è stato modificato. Ricarica prima di pubblicare.",
  STALE_MVP: "L'MVP o il tabellino è cambiato. Aggiorna la pagina prima di caricare la foto.",
  VERSION_EXISTS: "La versione storica del tabellino esiste già. Pubblicazione bloccata.",
};

export async function POST(request: NextRequest) {
  let uid: string;
  try { ({ uid } = await requireAdminApi(request)); }
  catch { return respond({ error: "Accesso amministratore richiesto." }, 403); }

  try {
    if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return respond({ error: "Richiesta troppo grande." }, 413);
    const text = await request.text();
    if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) return respond({ error: "Richiesta troppo grande." }, 413);
    let input: unknown;
    try { input = JSON.parse(text); } catch { return respond({ error: "Richiesta non valida." }, 400); }
    if (!record(input)) return respond({ error: "Richiesta non valida." }, 400);
    const { action, phase, matchId, expectedVersion } = input;
    if ((action !== "draft" && action !== "publish" && action !== "mvp-photo") ||
        (phase !== "regular" && phase !== "final") || !docId(matchId) ||
        (expectedVersion !== undefined && !nonnegativeInt(expectedVersion))) {
      return respond({ error: "Operazione, partita o versione non valida." }, 400);
    }
    const report = input.report;
    if (action !== "mvp-photo" && (!reportValid(report) || report.matchId !== matchId)) {
      return respond({ error: "Dati del tabellino non validi." }, 400);
    }
    const expectedMatch = input.expectedMatch;
    if (action === "publish" && (!record(expectedMatch) || !docId(expectedMatch.seasonId) ||
        !scalarId(expectedMatch.homeTeamId) || !scalarId(expectedMatch.awayTeamId) ||
        !String(expectedMatch.homeTeamId).trim() || !String(expectedMatch.awayTeamId).trim() ||
        String(expectedMatch.homeTeamId) === String(expectedMatch.awayTeamId))) {
      return respond({ error: "Identità della partita non valida." }, 400);
    }
    const expectedMvp = input.expectedMvpPlayerId;
    const photoUrl = typeof input.photoUrl === "string" ? input.photoUrl.trim() : "";
    if (action === "mvp-photo" && (phase !== "regular" || typeof expectedMvp !== "string" || !expectedMvp.trim() ||
        expectedVersion === undefined || !/^https:\/\//i.test(photoUrl) || photoUrl.length > 8192)) {
      return respond({ error: "Foto, MVP o versione non validi." }, 400);
    }

    const matchRef = adminDb.collection(phase === "regular" ? "matches" : "finalStageMatches").doc(matchId);
    const reportRef = adminDb.collection(phase === "regular" ? "matchReports" : "finalStageMatchReports").doc(matchId);
    const result = await adminDb.runTransaction(async tx => {
      await assertPlayerMergeUnlocked(adminDb, tx);
      const [matchSnap, reportSnap] = await tx.getAll(matchRef, reportRef);
      const stored = matchSnap.data();
      if (!stored || !docId(stored.seasonId)) throw new Error("STALE_MATCH");
      const seasonId = stored.seasonId;
      const season = await tx.get(adminDb.collection("seasons").doc(seasonId));
      if (!season.exists) throw new Error("STALE_MATCH");
      if (season.data()?.status === "completed") throw new Error("SEASON_CLOSED");
      const existing = reportSnap.data();
      if (existing?.seasonId !== undefined && existing.seasonId !== seasonId) throw new Error("STALE_MATCH");

      if (action === "mvp-photo") {
        if (existing?.status !== "published" || existing.data?.mvpPlayerId !== expectedMvp ||
            Number(existing.version ?? 0) !== expectedVersion || existing.data?.mvpPhotoUrl) throw new Error("STALE_MVP");
        if (!record(existing.data)) throw new Error("STALE_MVP");
        assertRecoveredMatchReferences(existing, existing.data, expectedVersion);
        await assertSeasonMatchReportReferencesAvailable(adminDb, tx, seasonId, existing.data);
        const updatedAt = FieldValue.serverTimestamp();
        const shadow = await prepareShadowIndex(adminDb, tx);
        stageShadowIndex(adminDb, tx, shadow, [{path: reportRef.path, after: {...existing, data: {...existing.data, mvpPhotoUrl: photoUrl}, updatedAt}}]);
        tx.update(reportRef, { "data.mvpPhotoUrl": photoUrl, updatedAt });
        return { ok: true, version: Number(expectedVersion) };
      }

      // Validate again in this narrowed branch rather than trusting a cast of JSON.
      if (!reportValid(report)) throw new Error("STALE_MATCH");
      if (action === "draft" && existing?.status === "published") return { ok: true, version: currentVersion(existing) };
      assertRecoveredMatchReferences(existing, report, expectedVersion);
      await assertSeasonMatchReportReferencesAvailable(adminDb, tx, seasonId, report);
      const payload = {
        matchId, seasonId, status: action === "draft" ? "draft" : "published",
        version: action === "draft" ? currentVersion(existing) : nextVersion(existing),
        data: report, updatedAt: FieldValue.serverTimestamp(),
        publishedAt: action === "draft" ? (existing?.publishedAt ?? null) : FieldValue.serverTimestamp(),
      };
      if (action === "draft") {
        // Updating the top-level 'data' field replaces the entire map, not only its leaves.
        const shadow = await prepareShadowIndex(adminDb, tx);
        stageShadowIndex(adminDb, tx, shadow, [{path: reportRef.path, after: {...existing, ...payload}}]);
        if (reportSnap.exists) tx.update(reportRef, payload); else tx.create(reportRef, payload);
        return { ok: true, version: Number(payload.version) };
      }

      if (!record(expectedMatch) || expectedMatch.seasonId !== seasonId ||
          String(expectedMatch.homeTeamId) !== String(stored.homeTeamId) ||
          String(expectedMatch.awayTeamId) !== String(stored.awayTeamId)) throw new Error("STALE_MATCH");
      // The former client transaction relied on Firestore's live transition rules.
      // Admin SDK bypasses those rules, so enforce the non-LIVE publication condition here.
      if (stored.status === "live") throw new Error("LIVE_MATCH");
      const lease = await tx.get(adminDb.collection("matchPublicationLocks").doc(seasonId));
      if ((lease.data()?.expiresAtMs ?? 0) > Date.now()) throw new Error("PUBLICATION_BUSY");
      // A quick-assist revision must never be overwritten by a versionless editor.
      if ((existing?.assistReview !== undefined && expectedVersion === undefined) ||
          (expectedVersion !== undefined && expectedVersion !== Number(existing?.version ?? 0))) throw new Error("STALE_VERSION");
      const version = Number(payload.version);
      const versionRef = reportRef.collection("versions").doc(String(version));
      if ((await tx.get(versionRef)).exists) throw new Error("VERSION_EXISTS");
      const jobId = `${phase}_${matchId}`;
      const draftRef = adminDb.collection("matchReportDrafts").doc(jobId);
      const jobRef = adminDb.collection("matchPublicationJobs").doc(jobId);
      const job = {phase, matchId, seasonId, version, status: "pending", attempts: 0, error: null, updatedAt: FieldValue.serverTimestamp()};
      const historical = {matchId, seasonId, version, data: report, publishedBy: uid, publishedAt: FieldValue.serverTimestamp()};
      const status = report.status === "postponed" ? "postponed" : report.status === "walkover" ? "walkover" : "played";
      const matchUpdate = {
        status, published: true, updatedAt: FieldValue.serverTimestamp(),
        ...(phase === "final" && status !== "postponed" ? {
          homeScore: report.homeScore, awayScore: report.awayScore,
          extraTimePlayed: report.extraTimePlayed === true,
          homePenalties: report.homePenalties ?? null, awayPenalties: report.awayPenalties ?? null,
        } : {}),
      };
      const shadow = await prepareShadowIndex(adminDb, tx);
      stageShadowIndex(adminDb, tx, shadow, [
        {path: draftRef.path, after: null}, {path: jobRef.path, after: job},
        {path: versionRef.path, after: historical}, {path: reportRef.path, after: {...existing, ...payload}},
        {path: matchRef.path, after: {...stored, ...matchUpdate}},
      ]);
      tx.delete(draftRef);
      tx.set(jobRef, job);
      tx.create(versionRef, historical);
      if (reportSnap.exists) tx.update(reportRef, payload); else tx.create(reportRef, payload);
      tx.update(matchRef, matchUpdate);
      return { ok: true, version };
    });
    return respond(result);
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (Object.prototype.hasOwnProperty.call(errors, code)) return respond({ code, error: errors[code] }, 409);
    console.error("Match report write refused", error);
    return respond({ error: "Impossibile salvare il tabellino. Riprova." }, 500);
  }
}
