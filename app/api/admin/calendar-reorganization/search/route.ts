import type { NextRequest } from "next/server";
import { requireAdminApi } from "@/src/lib/requireAdminApi";
import { adminDb } from "@/src/lib/firebaseAdmin";
import { handleCalendarAssistedSearch } from "@/src/server/calendar/CalendarAssistedSearchHttp";
import { readAssistedCalendarSearch } from "@/src/server/calendar/CalendarAssistedSearchLoader";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export async function POST(request: NextRequest) {
  return handleCalendarAssistedSearch(request, { authorize: () => requireAdminApi(request, true),
    search: command => readAssistedCalendarSearch(adminDb, command), reportUnexpected: error => console.error("Calendar assisted search", error) });
}
