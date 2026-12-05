import "server-only";
import type { NextRequest } from "next/server";
import { finalStageDemoApiEnabled, handleFinalStageDemoApi } from "@/src/services/final-stage/finalStageRosterDemoApi";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: NextRequest) {
  // No Firebase initialization in non-demo environments.
  if (!finalStageDemoApiEnabled(process.env)) return Response.json({ error: "DEMO_ONLY" }, {
    status: 404, headers: { "Cache-Control": "no-store" },
  });
  try {
    const { adminDb } = await import("@/src/lib/firebaseAdmin");
    const { requireAdminApi } = await import("@/src/lib/requireAdminApi");
    const { writeFinalStageRosterServerCandidate, editFinalStageRosterServerCandidate } = await import("@/src/services/final-stage/finalStageRosterDemo");
    if (Reflect.get(adminDb, "projectId") !== process.env.FIREBASE_ADMIN_PROJECT_ID)
      return Response.json({ error: "DEMO_ONLY" }, { status: 404, headers: { "Cache-Control": "no-store" } });
    return await handleFinalStageDemoApi(request, process.env, {
      authorize: requireAdminApi,
      write: (input, actorUid) => writeFinalStageRosterServerCandidate(adminDb, input, actorUid),
      edit: (input, actorUid) => editFinalStageRosterServerCandidate(adminDb, input, actorUid),
    });
  } catch {
    return Response.json({ error: "FINAL_STAGE_OPERATION_FAILED" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
