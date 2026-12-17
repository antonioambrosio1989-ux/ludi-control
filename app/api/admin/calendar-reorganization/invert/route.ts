import type { NextRequest } from "next/server";
import { requireAdminApi } from "@/src/lib/requireAdminApi";
import { adminDb } from "@/src/lib/firebaseAdmin";
import { calendarApplyWriteEnabled } from "@/src/server/calendar/CalendarReorganizationApplyGate";
import { readJson } from "@/src/server/calendar/CalendarReorganizationValidationHttp";
import { applyMatchDisplayInversion, handleInversionRequest } from "@/src/server/calendar/MatchDisplayInversion";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: NextRequest) {
  return handleInversionRequest({
    enabled: () => calendarApplyWriteEnabled(process.env, adminDb),
    authorize: () => requireAdminApi(request, true),
    readBody: () => readJson(request),
    run: command => applyMatchDisplayInversion(adminDb, command, () => calendarApplyWriteEnabled(process.env, adminDb)),
    log: error => console.error("Match display inversion", error),
  });
}
