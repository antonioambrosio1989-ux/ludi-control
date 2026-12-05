import "server-only";
import type { NextRequest } from "next/server";
import { communicationOperationalApiEnabled } from "@/src/services/discipline/communicationDemoEnvironment";
import { productionOperationalApiEnabled } from "@/src/services/operations/productionOperationalEnvironment";
import { communicationBodyLimit, parseCommunicationCommand } from "@/src/services/discipline/communicationDemoContract";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const json = (body: unknown, status: number) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function readJson(request: NextRequest): Promise<unknown> {
  const declared = request.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > communicationBodyLimit)) throw new Error("COMM_BODY_LIMIT");
  if (!request.body) throw new Error("COMM_INVALID");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > communicationBodyLimit) { await reader.cancel(); throw new Error("COMM_BODY_LIMIT"); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const buffer = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { buffer.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer)); }
  catch { throw new Error("COMM_INVALID"); }
}

export async function POST(request: NextRequest) {
  // Do not initialize Firebase outside the approved operational runtime.
  if (!communicationOperationalApiEnabled(process.env)) return json({ error: "COMM_DEMO_ONLY" }, 404);
  let committed = false;
  try {
    const { adminDb } = await import("@/src/lib/firebaseAdmin");
    const { assertCommunicationOperational } = await import("@/src/services/discipline/communicationDemoEnvironment");
    assertCommunicationOperational(adminDb);
    const { requireAdminApi } = await import("@/src/lib/requireAdminApi");
    const actor = await requireAdminApi(request, productionOperationalApiEnabled(process.env));
    if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
      return json({ error: "COMM_INVALID" }, 415);
    const command = parseCommunicationCommand(await readJson(request));
    const { readCommunicationOperational, writeCommunicationOperational } = await import("@/src/services/discipline/communicationWriteDemo");
    if (command.action !== "read") {
      await writeCommunicationOperational(adminDb, command, actor.uid);
      committed = true;
    }
    const snapshot = await readCommunicationOperational(adminDb, command, actor.uid);
    return json({ snapshot }, 200);
  } catch (error) {
    // The mutation may have succeeded before a subsequent refresh failed.
    // Never invite automatic retries with a new revision in that case.
    if (committed) return json({ error: "COMM_REFRESH_REQUIRED" }, 503);
    const message = error instanceof Error ? error.message : "";
    if (message === "UNAUTHORIZED") return json({ error: "UNAUTHORIZED" }, 401);
    if (message === "FORBIDDEN") return json({ error: "FORBIDDEN" }, 403);
    if (message === "COMM_DEMO_ONLY" || message === "OPERATIONAL_API_DISABLED") return json({ error: "COMM_DEMO_ONLY" }, 404);
    if (message === "OPERATIONAL_COMPETITION_REQUIRED") return json({ error: message }, 409);
    if (message === "COMM_BODY_LIMIT") return json({ error: message }, 413);
    if (message === "COMM_INVALID") return json({ error: message }, 400);
    if (/^(COMM|SHADOW)_[A-Z_]+$/.test(message)) return json({ error: message }, 409);
    if (message.includes("storico") || message.includes("storico sufficiente")) return json({ error: "COMM_SUSPENSION_HISTORY_INCOMPLETE" }, 409);
    return json({ error: "COMM_OPERATION_FAILED" }, 503);
  }
}
