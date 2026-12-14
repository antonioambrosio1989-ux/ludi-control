import { parseCalendarApplyCommand, type CalendarApplyCommand, type CalendarApplyReceipt, type CalendarApplyResult } from "../../services/calendar/CalendarReorganizationApply";
import { CalendarApplyRejected } from "./CalendarReorganizationApply";
import { CalendarValidationBlocked } from "./CalendarReorganizationValidator";
import { BodyTooLarge, readJson } from "./CalendarReorganizationValidationHttp";

const answer = (body: CalendarApplyResult, status: number) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
export async function handleCalendarApply(request: Request, deps: {
  enabled: () => boolean;
  authorize: () => Promise<{ uid: string }>;
  apply: (uid: string, command: CalendarApplyCommand) => Promise<CalendarApplyReceipt>;
  reportUnexpected?: (error: unknown) => void;
}): Promise<Response> {
  if (request.method !== "POST") return answer({ status: "blocked", issues: ["Metodo non consentito."] }, 405);
  if (!deps.enabled()) return answer({ status: "blocked", issues: ["Salvataggio calendario disabilitato per questo ambiente."] }, 403);
  let uid: string;
  try { uid = (await deps.authorize()).uid; }
  catch (error) { return answer({ status: "blocked", issues: ["Accesso amministratore richiesto."] }, error instanceof Error && error.message === "UNAUTHORIZED" ? 401 : 403); }
  let command: CalendarApplyCommand;
  try { command = parseCalendarApplyCommand(await readJson(request)); }
  catch (error) { return answer({ status: "invalid", issues: [error instanceof BodyTooLarge ? "Bozza troppo grande." : "Richiesta di salvataggio non valida."] }, error instanceof BodyTooLarge ? 413 : 400); }
  try { return answer(await deps.apply(uid, command), 200); }
  catch (error) {
    if (error instanceof CalendarApplyRejected) return answer({ status: error.status, issues: error.issues }, 409);
    if (error instanceof CalendarValidationBlocked) return answer({ status: "blocked", issues: [error.message] }, 409);
    deps.reportUnexpected?.(error);
    // A lost network response may be ambiguous. Idempotent retry of the SAME command is safe.
    return answer({ status: "blocked", issues: ["Esito del salvataggio non verificabile. Riprovare la stessa proposta o verificare il registro prima di crearne un'altra."] }, 503);
  }
}
