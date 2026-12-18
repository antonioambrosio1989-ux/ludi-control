import "server-only";
import type { NextRequest } from "next/server";
import { requireAdminApi } from "@/src/lib/requireAdminApi";
import { adminDb } from "@/src/lib/firebaseAdmin";
import { buildPlayerCleanupAudit, E2_COLLECTIONS } from "@/src/services/player/PlayerCleanupReadModel";
import { readPlayerCleanupInventory } from "@/src/server/player/PlayerCleanupAuditServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;
const response = (body: object, status = 200) =>
  Response.json(body, {status, headers: {"Cache-Control":"private, no-store"}});

/** E2 diagnostic only; there is deliberately no POST/DELETE route. */
export async function GET(request: NextRequest) {
  try {
    await requireAdminApi(request, true);
    const competitionId = request.nextUrl.searchParams.get("competitionId") ?? "";
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(competitionId)) return response({error:"COMPETITION_REQUIRED"},400);
    const competition = await adminDb.collection("competitions").doc(competitionId).get();
    if (!competition.exists) return response({error:"COMPETITION_NOT_FOUND"},404);
    const {inventory, documentsRead} = await readPlayerCleanupInventory(adminDb,E2_COLLECTIONS);
    return response({...buildPlayerCleanupAudit(inventory,competitionId),documentsRead,consistentSnapshot:false});
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code === "UNAUTHORIZED" || code === "FORBIDDEN") return response({error:code},code === "UNAUTHORIZED" ? 401 : 403);
    if (code.startsWith("AUDIT_READ_BUDGET_EXCEEDED")) return response({error:"AUDIT_LIMIT_EXCEEDED"},503);
    console.error("Player cleanup diagnostic failed",code.startsWith("AUDIT_") ? code : "READ_FAILED");
    return response({error:"AUDIT_READ_FAILED"},503);
  }
}
