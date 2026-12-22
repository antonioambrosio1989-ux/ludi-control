import type { QuickAssistTarget } from "./QuickAssistAdminApi";
import type { AssistReviewState } from "./QuickAssistReview";

export type QuickAssistSessionItem = {
  target: QuickAssistTarget;
  teamNames: Readonly<Record<string, string>>;
  label: string;
  state: AssistReviewState;
};
export type SessionOutcome = "completed" | "in_progress" | "skipped";
export type SessionResult = { item: QuickAssistSessionItem; outcome: SessionOutcome };
export type AssistSession = { queue: readonly QuickAssistSessionItem[]; results: readonly SessionResult[] };
export function sessionItemKey(target: QuickAssistTarget): string {
  return JSON.stringify([target.phase, target.seasonId, target.matchId]);
}
export function selectSessionItems(items: readonly QuickAssistSessionItem[], includeCompleted = false): QuickAssistSessionItem[] {
  const unique = new Map<string, QuickAssistSessionItem>();
  for (const item of items) {
    if (!includeCompleted && item.state === "completed") continue;
    const key = sessionItemKey(item.target);
    if (!unique.has(key)) unique.set(key, item);
  }
  return [...unique.values()];
}
export function startAssistSession(items: readonly QuickAssistSessionItem[]): AssistSession {
  return { queue: selectSessionItems(items, true).map(item => ({ ...item, target: {...item.target}, teamNames: {...item.teamNames} })), results: [] };
}
export function currentSessionItem(session: AssistSession): QuickAssistSessionItem | undefined {
  return session.queue[session.results.length];
}
export function finishSessionItem(session: AssistSession, target: QuickAssistTarget, outcome: SessionOutcome): AssistSession {
  const item = currentSessionItem(session);
  if (!item || sessionItemKey(item.target) !== sessionItemKey(target)) return session;
  return { ...session, results: [...session.results, { item, outcome }] };
}
export function summarizeSession(session: AssistSession) {
  return {
    completed: session.results.filter(r => r.outcome === "completed").length,
    partial: session.results.filter(r => r.outcome === "in_progress").length,
    skipped: session.results.filter(r => r.outcome === "skipped").length,
    remaining: session.queue.length - session.results.length,
  };
}
