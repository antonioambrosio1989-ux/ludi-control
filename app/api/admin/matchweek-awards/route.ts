import "server-only";
import type { NextRequest } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/src/lib/firebaseAdmin";
import { requireAdminApi } from "@/src/lib/requireAdminApi";
import { prepareShadowIndex, stageShadowIndex } from "@/src/services/player/playerMergeShadowIndex";
import { assertPlayerMergeUnlocked } from "@/src/services/player/playerMergeWriteGuard";
import { normalizeMatchweekAwards, assertMatchweekAwardReferencesAvailable } from "@/src/services/matchweek/MatchweekAwardsPlayerMergeGuard";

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
