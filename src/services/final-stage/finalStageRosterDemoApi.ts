import type { NextRequest } from "next/server";
import { finalStageOperationalApiEnabled } from "./finalStageRosterEnvironment";
import type { writeFinalStageRosterDemo, editFinalStageRosterDemo } from "./finalStageRosterDemo";
export { finalStageDemoApiEnabled } from "./finalStageRosterEnvironment";

type WriteRequest = Parameters<typeof writeFinalStageRosterDemo>[1];
type EditRequest = Parameters<typeof editFinalStageRosterDemo>[1];
type Dependencies = {
  authorize: (request: NextRequest) => Promise<{ uid: string }>;
  write: (request: WriteRequest, actorUid: string) => Promise<unknown>;
  edit: (request: EditRequest, actorUid: string) => Promise<unknown>;
};
const MAX_BYTES = 256 * 1024;
const respond = (status: number, body: object) => Response.json(body, {
  status, headers: { "Cache-Control": "no-store" },
});
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
async function readBody(request: NextRequest): Promise<unknown> {
  const reader = request.body?.getReader();
  if (!reader) throw new Error("INVALID_BODY");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let body = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BYTES) {
        await reader.cancel();
        throw new Error("BODY_TOO_LARGE");
      }
      body += decoder.decode(value, { stream: true });
    }
    return JSON.parse(body + decoder.decode()) as unknown;
  } finally { reader.releaseLock(); }
}
// The transactional service independently validates runtime, actor and all row fields.
export async function handleFinalStageDemoApi(request: NextRequest, env: NodeJS.ProcessEnv, deps: Dependencies) {
  if (!finalStageOperationalApiEnabled(env)) return respond(404, { error: "DEMO_ONLY" });
  let actor: { uid: string };
  try { actor = await deps.authorize(request); }
  catch (error) {
    const code = error instanceof Error ? error.message : "";
    return respond(code === "UNAUTHORIZED" ? 401 : code === "FORBIDDEN" ? 403 : 503,
      { error: "ADMIN_AUTH_REQUIRED" });
  }
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
    return respond(415, { error: "JSON_REQUIRED" });
  let raw: unknown;
  try { raw = await readBody(request); }
  catch (error) { return respond(error instanceof Error && error.message === "BODY_TOO_LARGE" ? 413 : 400, { error: "INVALID_BODY" }); }
  if (!record(raw) || !record(raw.payload)) return respond(400, { error: "INVALID_REQUEST" });
  const payload = raw.payload;
  try {
    if (raw.action === "import" || raw.action === "replace") {
      if (!Array.isArray(payload.players) || typeof payload.seasonId !== "string" ||
          (raw.action === "import" ? payload.replaceTeamId !== undefined : typeof payload.replaceTeamId !== "string"))
        return respond(400, { error: "INVALID_REQUEST" });
      return respond(200, { result: await deps.write(payload as WriteRequest, actor.uid) });
    }
    if (raw.action === "update" || raw.action === "remove") {
      if (typeof payload.seasonId !== "string" || typeof payload.finalStagePlayerId !== "string" ||
          typeof payload.expectedPlayerId !== "string") return respond(400, { error: "INVALID_REQUEST" });
      return respond(200, { result: await deps.edit({ ...payload, action: raw.action } as EditRequest, actor.uid) });
    }
    return respond(400, { error: "INVALID_REQUEST" });
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code === "FORBIDDEN") return respond(403, { error: "ADMIN_AUTH_REQUIRED" });
    if (code === "OPERATIONAL_API_DISABLED") return respond(404, { error: "DEMO_ONLY" });
    if (code === "OPERATIONAL_COMPETITION_REQUIRED") return respond(409, { error: code });
    if (code === "FINAL_STAGE_INVALID_REQUEST" || code === "FINAL_STAGE_INVALID_ROW") return respond(400, { error: code });
    if (/^FINAL_STAGE_[A-Z_]+$/.test(code) || code === "PLAYER_MERGE_BUSY" || code === "PLAYER_MERGE_MISSING" || code === "INDIVIDUAL_SEASON_ARCHIVED")
      return respond(409, { error: code });
    return respond(503, { error: "FINAL_STAGE_OPERATION_FAILED" });
  }
}
