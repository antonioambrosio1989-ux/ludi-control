import { CalendarRoutineRejected, parseCalendarRoutineCommand, type CalendarRoutineCommand } from "../../services/calendar/CalendarRoutineOperations";
import { CalendarValidationBlocked } from "./CalendarReorganizationValidator";
import { BodyTooLarge, readJson } from "./CalendarReorganizationValidationHttp";

type Receipt = { status: "saved"; changedMatchIds: string[] };
const answer = (body: Receipt | { status: "blocked"; issues: string[] }, status: number) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const blocked = (message: string, status: number) => answer({ status: "blocked", issues: [message] }, status);
export async function handleCalendarRoutine(request: Request, deps: {
  enabled: () => boolean;
  authorize: () => Promise<{ uid: string }>;
  run: (uid: string, command: CalendarRoutineCommand) => Promise<Receipt>;
  reportUnexpected?: (error: unknown) => void;
}): Promise<Response> {
  if (request.method !== "POST") return blocked("Metodo non consentito.", 405);
  if (!deps.enabled()) return blocked("Operazione calendario disabilitata per questo ambiente.", 403);
  let uid: string;
  try { uid = (await deps.authorize()).uid; }
  catch (error) { return blocked("Accesso amministratore richiesto.", error instanceof Error && error.message === "UNAUTHORIZED" ? 401 : 403); }
  let c: CalendarRoutineCommand;
  try { c = parseCalendarRoutineCommand(await readJson(request)); }
  catch (error) { return blocked(error instanceof CalendarRoutineRejected ? error.message : "Richiesta non valida.", error instanceof BodyTooLarge ? 413 : 400); }
  try { return answer(await deps.run(uid, c), 200); }
  catch (error) {
    if (error instanceof CalendarRoutineRejected || error instanceof CalendarValidationBlocked) return blocked(error.message, 409);
    deps.reportUnexpected?.(error);
    return blocked("Esito non verificabile: aggiornare il calendario prima di ripetere l'operazione.", 503);
  }
}
