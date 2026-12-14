import type { NextRequest } from "next/server";
import { requireAdminApi } from "@/src/lib/requireAdminApi";
import { adminDb } from "@/src/lib/firebaseAdmin";
import { calendarApplyWriteEnabled } from "@/src/server/calendar/CalendarReorganizationApplyGate";
import { handleCalendarRoutine } from "@/src/server/calendar/CalendarRoutineOperationsHttp";
import { runCalendarRoutineOnAuthorizedDb } from "@/src/server/calendar/CalendarRoutineOperationsLoader";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: NextRequest) {
  return handleCalendarRoutine(request, {
    enabled: () => calendarApplyWriteEnabled(process.env, adminDb),
    authorize: () => requireAdminApi(request, true),
    run: (uid, command) => runCalendarRoutineOnAuthorizedDb(adminDb, uid, command),
    reportUnexpected: error => console.error("Calendar routine operation", error),
  });
}
