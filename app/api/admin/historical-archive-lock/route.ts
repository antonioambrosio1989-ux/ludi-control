import "server-only";
import type { NextRequest } from "next/server";
import { adminDb } from "@/src/lib/firebaseAdmin";
import { requireAdminApi } from "@/src/lib/requireAdminApi";
import { acquireHistoricalArchiveLock, releaseHistoricalArchiveLock, HISTORICAL_ARCHIVE_ACTIONS, type HistoricalArchiveAction } from "@/src/services/season/historicalArchiveLock";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const reply = (data: object, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: NextRequest) {
  let uid: string;
  try { ({ uid } = await requireAdminApi(request)); }
  catch { return reply({ error: "Accesso amministratore richiesto." }, 403); }
  try {
    const raw = await request.text();
    if (Buffer.byteLength(raw, "utf8") > 4096) return reply({ error: "Richiesta troppo grande." }, 413);
    let input: unknown;
    try { input = JSON.parse(raw); } catch { return reply({ error: "Richiesta non valida." }, 400); }
    if (!input || typeof input !== "object" || Array.isArray(input)) return reply({ error: "Richiesta non valida." }, 400);
    const data = input as Record<string, unknown>;
    if (data.action === "acquire" && HISTORICAL_ARCHIVE_ACTIONS.includes(data.operation as HistoricalArchiveAction)) {
      const token = await acquireHistoricalArchiveLock(adminDb, uid, data.operation as HistoricalArchiveAction);
      return reply({ ok: true, token });
    }
    if (data.action === "release" && typeof data.token === "string" && /^[a-f0-9-]{36}$/.test(data.token)) {
      await releaseHistoricalArchiveLock(adminDb, uid, data.token);
      return reply({ ok: true });
    }
    return reply({ error: "Richiesta non valida." }, 400);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message === "ARCHIVE_BUSY") return reply({ error: "Archivio storico occupato o da verificare: non avviare altre operazioni." }, 409);
    if (message === "PLAYER_MERGE_BUSY") return reply({ error: "Unione o ripristino giocatori in corso." }, 409);
    if (message === "ARCHIVE_LOCK_NOT_OWNED") return reply({ error: "Blocco archivio non posseduto." }, 409);
    console.error("Historical archive lock operation failed", error);
    return reply({ error: "Blocco archivio non disponibile: verificare lo stato prima di riprovare." }, 500);
  }
}
