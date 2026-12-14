import type { NextRequest } from "next/server";
import { requireAdminApi } from "@/src/lib/requireAdminApi";
import { adminDb } from "@/src/lib/firebaseAdmin";
import { calendarApplyWriteEnabled } from "@/src/server/calendar/CalendarReorganizationApplyGate";
import { handleCalendarApply } from "@/src/server/calendar/CalendarReorganizationApplyHttp";
import { applyCalendarToAuthorizedDb } from "@/src/server/calendar/CalendarReorganizationApplyLoader";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: NextRequest) {
  return handleCalendarApply(request, {
    enabled: () => calendarApplyWriteEnabled(process.env, adminDb),
    authorize: () => requireAdminApi(request, true),
    apply: (uid, command) => applyCalendarToAuthorizedDb(adminDb, uid, command),
    reportUnexpected: error => console.error("Calendar reorganization apply", error),
  });
}
