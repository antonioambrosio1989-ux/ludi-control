import { MAX_VALIDATION_BODY_BYTES, parseCalendarValidationCommand, validationResult, type CalendarValidationResult, type CalendarValidationCommand } from "../../services/calendar/CalendarReorganizationValidation";
import { CalendarValidationBlocked, validateAuthoritativeCalendar, type CalendarValidationSnapshot } from "./CalendarReorganizationValidator";

const answer = (body: CalendarValidationResult, status: number) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
export class BodyTooLarge extends Error {}
export async function readJson(request: Request): Promise<unknown> {
  if (Number(request.headers.get("content-length")) > MAX_VALIDATION_BODY_BYTES) throw new BodyTooLarge();
  if (!request.body) throw new Error("MISSING_BODY");
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let length = 0, text = "";
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.byteLength;
      if (length > MAX_VALIDATION_BODY_BYTES) {
        await reader.cancel();
        throw new BodyTooLarge();
      }
      text += decoder.decode(part.value, { stream: true });
    }
    text += decoder.decode();
    return JSON.parse(text);
  } finally { reader.releaseLock(); }
}

/** Dependencies keep the HTTP boundary independently testable without any Firebase connection. */
export async function handleCalendarValidation(request: Request, deps: {
  authorize: () => Promise<unknown>;
  readSnapshot: (seasonId: string, command: CalendarValidationCommand) => Promise<CalendarValidationSnapshot>;
  validateSnapshot?: (snapshot: CalendarValidationSnapshot, command: CalendarValidationCommand) => CalendarValidationResult;
  reportUnexpected?: (error: unknown) => void;
}): Promise<Response> {
  if (request.method !== "POST") return answer(validationResult("blocked", ["Metodo non consentito."]), 405);
  try { await deps.authorize(); }
  catch (error) {
    return answer(validationResult("blocked", ["Accesso amministratore richiesto."]), error instanceof Error && error.message === "UNAUTHORIZED" ? 401 : 403);
  }
  let command;
  try { command = parseCalendarValidationCommand(await readJson(request)); }
  catch (error) {
    return answer(validationResult("invalid", [error instanceof BodyTooLarge ? "Bozza troppo grande." : "Richiesta di verifica calendario non valida."]), error instanceof BodyTooLarge ? 413 : 400);
  }
  try {
    const snapshot = await deps.readSnapshot(command.seasonId, command);
    const result = (deps.validateSnapshot ?? validateAuthoritativeCalendar)(snapshot, command);
    return answer(result, result.status === "valid" ? 200 : 409);
  } catch (error) {
    if (error instanceof CalendarValidationBlocked) return answer(validationResult("blocked", [error.message]), 409);
    deps.reportUnexpected?.(error);
    return answer(validationResult("blocked", ["Impossibile verificare il calendario sul server. Nessuna modifica applicata."]), 503);
  }
}
