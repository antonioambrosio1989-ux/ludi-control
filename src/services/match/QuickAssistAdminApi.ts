import { auth } from "@/src/lib/firebase";
import type { AssistReviewRequest, AssistReviewState, AssistRow } from "./QuickAssistReview";

export type QuickAssistTarget = { phase: "regular" | "final"; matchId: string; seasonId: string };
export type QuickAssistPreview = {
  ok: true; version: number; state: AssistReviewState; rows: AssistRow[];
  teams: { teamId: string; maxAssists: number }[];
};
export type QuickAssistSaved = { ok: true; version: number; state: AssistReviewState; changedPlayers: number };
export class QuickAssistApiError extends Error {
  constructor(message: string, readonly code?: string) { super(message); }
}
async function request<T>(body: object): Promise<T> {
  const user = auth.currentUser;
  if (!user) throw new QuickAssistApiError("Accedi nuovamente come amministratore.");
  const response = await fetch("/api/admin/match-assists", {
    method: "POST", cache: "no-store",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok || result?.ok !== true || !Number.isSafeInteger(result.version))
    throw new QuickAssistApiError(result?.error || "Impossibile elaborare gli assist.", result?.code);
  return result as T;
}
export const QuickAssistAdminApi = {
  inspect(target: QuickAssistTarget): Promise<QuickAssistPreview> {
    return request({ ...target, action: "inspect" });
  },
  save(target: QuickAssistTarget, input: AssistReviewRequest): Promise<QuickAssistSaved> {
    return request({ ...target, ...input, action: "save" });
  },
};
