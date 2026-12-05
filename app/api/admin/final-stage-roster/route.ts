import "server-only";
import type { NextRequest } from "next/server";
import { handleFinalStageDemoApi } from "@/src/services/final-stage/finalStageRosterDemoApi";
import { finalStageOperationalApiEnabled } from "@/src/services/final-stage/finalStageRosterEnvironment";
import { assertProductionOperationalDb, productionOperationalApiEnabled } from "@/src/services/operations/productionOperationalEnvironment";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: NextRequest) {
  // Do not initialize Firebase in an unapproved environment.
  if (!finalStageOperationalApiEnabled(process.env)) return Response.json({ error: "DEMO_ONLY" }, {
    status: 404, headers: { "Cache-Control": "no-store" },
  });
  try {
    const { adminDb } = await import("@/src/lib/firebaseAdmin");
    const { requireAdminApi } = await import("@/src/lib/requireAdminApi");
    const { writeFinalStageRosterServerCandidate, editFinalStageRosterServerCandidate } = await import("@/src/services/final-stage/finalStageRosterDemo");
    const production = productionOperationalApiEnabled(process.env);
    if (production) assertProductionOperationalDb(adminDb, process.env);
    if (Reflect.get(adminDb, "projectId") !== process.env.FIREBASE_ADMIN_PROJECT_ID)
      return Response.json({ error: "DEMO_ONLY" }, { status: 404, headers: { "Cache-Control": "no-store" } });
    return await handleFinalStageDemoApi(request, process.env, {
      authorize: req => requireAdminApi(req, production),
      write: (input, actorUid) => writeFinalStageRosterServerCandidate(adminDb, input, actorUid),
      edit: (input, actorUid) => editFinalStageRosterServerCandidate(adminDb, input, actorUid),
    });
  } catch (error) {
    if (error instanceof Error && error.message === "OPERATIONAL_API_DISABLED")
      return Response.json({ error: "DEMO_ONLY" }, { status: 404, headers: { "Cache-Control": "no-store" } });
    return Response.json({ error: "FINAL_STAGE_OPERATION_FAILED" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
