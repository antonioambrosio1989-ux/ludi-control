import "server-only";
import type { NextRequest } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/src/lib/firebaseAdmin";
import { requireAdminApi } from "@/src/lib/requireAdminApi";
import { assertPlayerMergeUnlocked } from "@/src/services/player/playerMergeWriteGuard";
import { HISTORICAL_ARCHIVE_LOCK_PATH } from "@/src/services/season/historicalArchiveLock";
import { assertChampionsReferencesAvailable, decodeChampionsWrite } from "@/src/services/awards/HallOfChampionsPlayerMergeGuard";
import { prepareShadowIndex, stageShadowIndex } from "@/src/services/player/playerMergeShadowIndex";
import { isRecord } from "@/src/services/awards/HallOfChampionsWire";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const reply = (data: object, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
const MAX_BYTES = 512 * 1024;
const actions = ["create", "update", "delete", "archive-restore", "archive-update", "archive-delete"];
export async function POST(request: NextRequest) {
  let uid: string;
  try { ({ uid } = await requireAdminApi(request)); }
  catch { return reply({ error: "Accesso amministratore richiesto." }, 403); }
  try {
    if (Number(request.headers.get("content-length") ?? 0) > MAX_BYTES) return reply({ error: "Richiesta troppo grande." }, 413);
    const raw = await request.text();
    if (Buffer.byteLength(raw, "utf8") > MAX_BYTES) return reply({ error: "Richiesta troppo grande." }, 413);
    let input: unknown;
    try { input = JSON.parse(raw); } catch { return reply({ error: "Richiesta non valida." }, 400); }
    if (!isRecord(input) || Object.keys(input).some(k => !["action", "id", "data", "archiveToken"].includes(k)) || typeof input.action !== "string" || !actions.includes(input.action)) throw new Error("INVALID_CHAMPIONS");
    const { action, id, archiveToken } = input;
    const archiveAction = action.startsWith("archive-");
    const removing = action === "delete" || action === "archive-delete";
    if (action === "create" ? id !== undefined : typeof id !== "string" || !id || id.includes("/") || id === "." || id === ".." || Buffer.byteLength(id, "utf8") > 1500) throw new Error("INVALID_CHAMPIONS");
    if (archiveToken !== undefined && (typeof archiveToken !== "string" || !archiveToken || archiveToken.length > 128)) throw new Error("INVALID_CHAMPIONS");
    if (removing && input.data !== undefined) throw new Error("INVALID_CHAMPIONS");
    const data = removing ? undefined : decodeChampionsWrite(input.data, action === "archive-restore" ? "archive-restore" : action === "archive-update" ? "archive-update" : "normal");
    const collection = adminDb.collection("hallOfChampions");
    const ref = action === "create" ? collection.doc() : collection.doc(id as string);
    await adminDb.runTransaction(async tx => {
      await assertPlayerMergeUnlocked(adminDb, tx);
      const lock = await tx.get(adminDb.doc(HISTORICAL_ARCHIVE_LOCK_PATH));
      if (lock.exists) {
        if (typeof archiveToken !== "string" || lock.get("token") !== archiveToken || lock.get("uid") !== uid) throw new Error("ARCHIVE_BUSY");
      } else if (archiveAction || archiveToken !== undefined) throw new Error("ARCHIVE_LOCK_NOT_OWNED");
      const before = await tx.get(ref);
      if (removing) {
        if (!before.exists && action === "delete") throw new Error("CHAMPIONS_NOT_FOUND");
        if (before.exists) {
          const shadow = await prepareShadowIndex(adminDb, tx);
          stageShadowIndex(adminDb, tx, shadow, [{path: ref.path, after: null}]);
          tx.delete(ref);
        }
        return;
      }
      if (!data) throw new Error("INVALID_CHAMPIONS");
      const creating = action === "create" || action === "archive-restore";
      if (creating && before.exists) throw new Error("CHAMPIONS_EXISTS");
      if (!creating && !before.exists) throw new Error("CHAMPIONS_NOT_FOUND");
      await assertChampionsReferencesAvailable(adminDb, tx, creating ? data : { ...before.data(), ...data });
      const payload = action === "archive-restore" ? data : action === "create"
        ? { ...data, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }
        : { ...data, updatedAt: FieldValue.serverTimestamp() };
      const shadow = await prepareShadowIndex(adminDb, tx);
      stageShadowIndex(adminDb, tx, shadow, [{path: ref.path, after: creating ? payload : {...before.data(), ...payload}}]);
      if (creating) tx.create(ref, payload);
      else tx.update(ref, payload);
    });
    return reply({ ok: true, id: ref.id });
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code === "INVALID_CHAMPIONS") return reply({ code, error: "Dati Albo d'Oro non validi." }, 400);
    if (code === "CHAMPIONS_TOO_LARGE") return reply({ code, error: "Troppi identificativi da verificare." }, 413);
    if (code === "CHAMPIONS_NOT_FOUND") return reply({ code, error: "La voce dell'Albo d'Oro non esiste." }, 404);
    if (["PLAYER_MERGE_BUSY", "ARCHIVE_BUSY", "ARCHIVE_LOCK_NOT_OWNED", "CHAMPIONS_EXISTS"].includes(code)) return reply({ code, error: "Operazione concorrente o archivio non autorizzato: verificare lo stato prima di riprovare." }, 409);
    if (code === "STALE_CHAMPIONS_PLAYER") return reply({ code, error: "L'Albo d'Oro contiene un giocatore unificato. Aggiorna i riferimenti." }, 409);
    console.error("Hall of Champions write failed", error);
    return reply({ error: "Salvataggio Albo d'Oro non riuscito." }, 500);
  }
}
