import { NextResponse } from "next/server";

export const runtime = "nodejs";

// Fail closed: no checkout sessions while payment compliance is pending.
export async function POST(request?: Request) {
  void request;
  return NextResponse.json(
    { error: "Acquisto online non disponibile.", code: "GAMES_CHECKOUT_DISABLED" },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}
