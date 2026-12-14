import { assistedResult, parseCalendarAssistedSearchCommand, type CalendarAssistedSearchCommand, type CalendarAssistedSearchResult } from "../../services/calendar/CalendarAssistedSearch";
import { BodyTooLarge, readJson } from "./CalendarReorganizationValidationHttp";
import { CalendarValidationBlocked } from "./CalendarReorganizationValidator";
const answer = (body: CalendarAssistedSearchResult, status: number) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
export async function handleCalendarAssistedSearch(request: Request, deps: {
  authorize: () => Promise<unknown>;
  search: (command: CalendarAssistedSearchCommand) => Promise<CalendarAssistedSearchResult>;
  reportUnexpected?: (error: unknown) => void;
}): Promise<Response> {
  if (request.method !== "POST") return answer(assistedResult("blocked", ["Metodo non consentito."]),405);
  try { await deps.authorize(); }
  catch (error) { return answer(assistedResult("blocked", ["Accesso amministratore richiesto."]), error instanceof Error && error.message === "UNAUTHORIZED" ? 401 : 403); }
  let command;
  try { command = parseCalendarAssistedSearchCommand(await readJson(request)); }
  catch (error) { return answer(assistedResult("blocked", [error instanceof BodyTooLarge ? "Richiesta troppo grande." : "Richiesta ricerca non valida."]), error instanceof BodyTooLarge ? 413 : 400); }
  try {
    const result = await deps.search(command);
    return answer(result, result.status === "blocked" || result.status === "stale" ? 409 : 200);
  } catch (error) {
    if (error instanceof CalendarValidationBlocked) return answer(assistedResult("blocked", [error.message]),409);
    deps.reportUnexpected?.(error);
    return answer(assistedResult("blocked", ["Ricerca server non disponibile. Nessuna modifica applicata."]),503);
  }
}
