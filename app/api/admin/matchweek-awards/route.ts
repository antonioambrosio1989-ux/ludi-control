import "server-only";
import type { NextRequest } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/src/lib/firebaseAdmin";
import { requireAdminApi } from "@/src/lib/requireAdminApi";
import { prepareShadowIndex, stageShadowIndex } from "@/src/services/player/playerMergeShadowIndex";
import { assertPlayerMergeUnlocked } from "@/src/services/player/playerMergeWriteGuard";
import { normalizeMatchweekAwards, assertMatchweekAwardReferencesAvailable } from "@/src/services/matchweek/MatchweekAwardsPlayerMergeGuard";

import { goalOfTheWeekScorerIds, parseGoalOfTheWeek, sameGoalOfTheWeek } from "@/src/services/matchweek/GoalOfTheWeek";
import { verifyWithdrawalPublishedSnapshot } from "@/src/services/withdrawal/WithdrawalPublishedBoundaryRules";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const reply = (data: object, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
const MAX_BYTES = 512 * 1024;
export async function POST(request: NextRequest) {
  try { await requireAdminApi(request); }
  catch { return reply({ error: "Accesso amministratore richiesto." }, 403); }
  try {
    if (Number(request.headers.get("content-length") ?? 0) > MAX_BYTES) return reply({ error: "Richiesta troppo grande." }, 413);
    const raw = await request.text();
    if (Buffer.byteLength(raw, "utf8") > MAX_BYTES) return reply({ error: "Richiesta troppo grande." }, 413);
    let input: unknown;
    try { input = JSON.parse(raw); } catch { return reply({ error: "Richiesta non valida." }, 400); }
    const data = normalizeMatchweekAwards(input);
    const ref = adminDb.collection("matchweekAwards").doc(`${data.seasonId}-mw${data.matchweek}`);
    await adminDb.runTransaction(async tx => {
      await assertPlayerMergeUnlocked(adminDb, tx);
      const before = await tx.get(ref);
      // Top-level replacements remove obsolete nested values, while fields not
      // supplied by the existing client (including legacy metadata) survive.
      await assertMatchweekAwardReferencesAvailable(adminDb, tx, { ...before.data(), ...data });
      const write = { ...data, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() };
      const shadow = await prepareShadowIndex(adminDb, tx);
      stageShadowIndex(adminDb, tx, shadow, [{path: ref.path, after: { ...before.data(), ...write }}]);
      tx.set(ref, write, { mergeFields: Object.keys(write) });
    });
    return reply({ ok: true });
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code === "INVALID_AWARDS" || code === "INVALID_PUBLICATION") return reply({ code, error: "Dati dei premi o della pubblicazione non validi." }, 400);
    if (code === "PLAYER_MERGE_BUSY") return reply({ code, error: "Unione o ripristino giocatori in corso. Riprova dopo la conclusione." }, 409);
    if (code === "STALE_AWARDS_PLAYER") return reply({ code, error: "I premi contengono un giocatore unificato. Aggiorna la pagina e correggi i riferimenti." }, 409);
    if (code === "AWARDS_TOO_LARGE") return reply({ code, error: "Troppi identificativi da verificare." }, 413);
    console.error("Matchweek awards operation failed", error);
    return reply({ error: "Salvataggio dei premi non riuscito." }, 500);
  }
}


// Independent editorial change; never rewrites TOTW/POTW or their timestamps.
export async function PATCH(request: NextRequest) {
  try { await requireAdminApi(request, true); }
  catch { return reply({ error: "Accesso amministratore richiesto." }, 403); }
  try {
    if (Number(request.headers.get("content-length") ?? 0) > 4096) return reply({ error: "Richiesta troppo grande." }, 413);
    const raw = await request.text();
    if (Buffer.byteLength(raw, "utf8") > 4096) return reply({ error: "Richiesta troppo grande." }, 413);
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("INVALID_GOTW");
    const input = parsed as Record<string, unknown>;
    if (Object.keys(input).some(key => !["seasonId", "matchweek", "selection", "expected"].includes(key)) ||
        typeof input.seasonId !== "string" || !/^[A-Za-z0-9_-]{1,180}$/.test(input.seasonId) ||
        typeof input.matchweek !== "number" || !Number.isSafeInteger(input.matchweek) || input.matchweek < 1) throw new Error("INVALID_GOTW");
    const { seasonId, matchweek } = input;
    const selection = parseGoalOfTheWeek(input.selection);
    const expected = parseGoalOfTheWeek(input.expected);
    const seasonRef = adminDb.collection("seasons").doc(seasonId);
    const ref = adminDb.collection("matchweekAwards").doc(`${seasonId}-mw${matchweek}`);
    await adminDb.runTransaction(async tx => {
      await assertPlayerMergeUnlocked(adminDb, tx);
      const [before, season] = await tx.getAll(ref, seasonRef);
      const existing = before.data();
      if (!season.exists || typeof season.data()?.competitionId !== "string" ||
          (existing && (existing.seasonId !== seasonId || existing.matchweek !== matchweek))) throw new Error("INVALID_GOTW");
      if (!sameGoalOfTheWeek(parseGoalOfTheWeek(existing?.goalOfTheWeek ?? null), expected)) throw new Error("STALE_GOTW");
      if (selection) {
        const [match, report, player] = await tx.getAll(
          adminDb.collection("matches").doc(selection.matchId),
          adminDb.collection("matchReports").doc(selection.matchId),
          adminDb.collection("players").doc(selection.playerId),
        );
        const registrations = await tx.get(seasonRef.collection("withdrawalRegistrations"));
        const verified = verifyWithdrawalPublishedSnapshot(seasonId, registrations.docs.map(row => row.data()));
        const m = match.data();
        if (!m || !player.exists || player.data()?.competitionId !== season.data()?.competitionId ||
            !goalOfTheWeekScorerIds({ ...m, id: match.id }, report.data(), seasonId, matchweek).includes(selection.playerId) ||
            verified.some(row => row.state === "active" && row.policy === "void_all" &&
              [String(m.homeTeamId), String(m.awayTeamId)].includes(row.teamId))) throw new Error("INVALID_GOTW_SCORER");
      }
      if (!existing && !selection) return;
      const emptyLineup = { goalkeeperPlayerId: null, defenderPlayerIds: [], forwardPlayerIds: [], outfieldPlayerIds: [] };
      const write = existing ? { goalOfTheWeek: selection } : {
        seasonId, matchweek, status: "draft",
        suggestedLineup: emptyLineup, confirmedLineup: emptyLineup, confirmedTeamOfWeekPlayers: [],
        goalOfTheWeek: selection, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
      };
      const after = { ...existing, ...write };
      await assertMatchweekAwardReferencesAvailable(adminDb, tx, after);
      const shadow = await prepareShadowIndex(adminDb, tx);
      stageShadowIndex(adminDb, tx, shadow, [{ path: ref.path, after }]);
      if (existing) tx.update(ref, write); else tx.create(ref, write);
    });
    return reply({ ok: true });
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (error instanceof SyntaxError || code === "INVALID_GOTW") return reply({ error: "Selezione GOTW non valida." }, 400);
    if (code === "INVALID_GOTW_SCORER") return reply({ error: "Il giocatore non risulta marcatore di una gara ufficiale della Matchweek." }, 409);
    if (code === "STALE_GOTW") return reply({ error: "GOTW modificato da un altro amministratore. Ricarica la pagina." }, 409);
    if (code === "PLAYER_MERGE_BUSY" || code === "STALE_AWARDS_PLAYER") return reply({ error: "Riferimenti giocatore non disponibili. Ricarica la pagina." }, 409);
    console.error("GOTW operation failed", error);
    return reply({ error: "Salvataggio GOTW non riuscito." }, 500);
  }
}
