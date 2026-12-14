import type { NextRequest } from "next/server";
import { requireAdminApi } from "@/src/lib/requireAdminApi";
import { adminDb } from "@/src/lib/firebaseAdmin";
import { handleCalendarValidation } from "@/src/server/calendar/CalendarReorganizationValidationHttp";
import { readProtectedCalendarSnapshot } from "@/src/server/calendar/CalendarSportingProtectionLoader";
import { validateProtectedCalendar } from "@/src/server/calendar/CalendarSportingProtection";

import { calendarApplyWriteEnabled } from "@/src/server/calendar/CalendarReorganizationApplyGate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Read-only structural and sporting verification. */
export async function POST(request: NextRequest) {
  return handleCalendarValidation(request, {
    authorize: () => requireAdminApi(request, true),
    readSnapshot: (_seasonId, command) => readProtectedCalendarSnapshot(adminDb, command),
    validateSnapshot: (snapshot, command) => ({ ...validateProtectedCalendar(snapshot, command), applyAvailable: calendarApplyWriteEnabled(process.env, adminDb) }),
    reportUnexpected: error => console.error("Calendar reorganization validation", error),
  });
}
