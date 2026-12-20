import { NextResponse } from "next/server";

// A2B1: explicitly signal temporary maintenance, never success or invalid input.
export function playerWriteMaintenanceResponse(error: unknown): NextResponse | null {
  if (!(error instanceof Error) || error.message !== "PLAYER_MERGE_BUSY") return null;
  return NextResponse.json(
    { error: "Manutenzione giocatori in corso. Riprova tra poco.", code: "PLAYER_MERGE_BUSY" },
    { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "30" } },
  );
}
