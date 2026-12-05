import { parseCommunicationCommand, parseCommunicationContent, type CommunicationCommand, type CommunicationTarget } from "./communicationDemoContract";
import type { OfficialCommunication } from "../../types/OfficialCommunication";
import type { FinalStageOfficialCommunication } from "../../types/FinalStageOfficialCommunication";

type ClientDependencies = { enabled: boolean; getIdToken: () => Promise<string | null>; transport: (path: string, init: RequestInit) => Promise<Response> };
export type CommunicationEditorSnapshot<T> = { version: string | null; communication: T | null };
type EditorCommunication = OfficialCommunication | FinalStageOfficialCommunication;
function errorMessage(code: string): string {
  switch (code) {
    case "COMM_DEMO_ONLY": return "Servizio comunicati non abilitato in questo ambiente.";
    case "OPERATIONAL_COMPETITION_REQUIRED": case "COMM_PLAYER_COMPETITION_MISMATCH": return "Competizione non verificabile o giocatore appartenente a un’altra competizione.";
    case "COMM_STALE": return "Il comunicato è stato modificato. Ricarica la pagina prima di proseguire.";
    case "COMM_BUSY": return "Unione anagrafica in corso: operazione bloccata.";
    case "COMM_PLAYER_UNAVAILABLE": return "Uno o più riferimenti ai giocatori non sono più disponibili.";
    case "COMM_SUSPENSION_INACTIVE": case "COMM_SUSPENSION_HISTORY_INCOMPLETE": return "Squalifica storica, già completata o non verificabile: pubblicazione bloccata.";
    case "COMM_REFRESH_REQUIRED": return "Aggiornamento confermato dal server, ma rilettura non riuscita. Ricarica la pagina.";
    case "COMM_DRAFT_REQUIRED": return "Salva una bozza valida prima di pubblicare.";
    case "UNAUTHORIZED": case "FORBIDDEN": return "Sessione amministratore non autorizzata.";
    default: return `Operazione non completata (${code}). Ricarica la pagina per verificare lo stato.`;
  }
}
export function createCommunicationDemoClient(deps: ClientDependencies) {
  async function execute(command: CommunicationCommand): Promise<CommunicationEditorSnapshot<EditorCommunication>> {
    if (!deps.enabled) throw new Error(errorMessage("COMM_DEMO_ONLY"));
    // Strip UI-only fields and do not send an implicit latest revision.
    const body = parseCommunicationCommand(command);
    const token = await deps.getIdToken();
    if (!token) throw new Error(errorMessage("UNAUTHORIZED"));
    const response = await deps.transport("/api/admin/communications", {
      method: "POST", cache: "no-store", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    const result = await response.json() as { error?: string; snapshot?: { version: unknown; communication: unknown } };
    if (!response.ok) throw new Error(errorMessage(result.error ?? "COMM_OPERATION_FAILED"));
    const snapshot = result.snapshot;
    if (!snapshot) throw new Error("COMM_RESPONSE_INVALID");
    if (snapshot.communication === null && snapshot.version === null) return { version: null, communication: null };
    if (!snapshot.communication || typeof snapshot.communication !== "object" || typeof snapshot.version !== "string" ||
      !/^\d{1,15}:\d{1,9}$/.test(snapshot.version)) throw new Error("COMM_RESPONSE_INVALID");
    const row = snapshot.communication as Record<string, unknown>;
    const id = `${command.seasonId}-${command.phase === "regular" ? "mw" : "fs"}${command.week}`;
    if (row.id !== id || row.seasonId !== command.seasonId || (row.status !== "draft" && row.status !== "published") ||
        (command.phase === "regular" ? row.matchweek !== command.week : row.finalStageWeek !== command.week || row.phase !== "finalStage")) throw new Error("COMM_RESPONSE_INVALID");
    const content = parseCommunicationContent(row);
    const common = { ...content, id, seasonId: command.seasonId, status: row.status as EditorCommunication["status"],
      ...(typeof row.createdAt === "string" ? { createdAt: row.createdAt } : {}),
      ...(typeof row.updatedAt === "string" ? { updatedAt: row.updatedAt } : {}),
      ...(typeof row.publishedAt === "string" ? { publishedAt: row.publishedAt } : {}) };
    const communication: EditorCommunication = command.phase === "regular" ? { ...common, matchweek: command.week } :
      { ...common, phase: "finalStage", finalStageWeek: command.week, roundSlug: `fs${command.week}` };
    return { version: snapshot.version, communication };
  }
  return {
    async read<T extends EditorCommunication>(target: CommunicationTarget): Promise<CommunicationEditorSnapshot<T>> {
      return await execute({ ...target, action: "read" }) as CommunicationEditorSnapshot<T>;
    },
    async mutate<T extends EditorCommunication>(command: Exclude<CommunicationCommand, { action: "read" }>): Promise<CommunicationEditorSnapshot<T>> {
      return await execute(command) as CommunicationEditorSnapshot<T>;
    },
  };
}
