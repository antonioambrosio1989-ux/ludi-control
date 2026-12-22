"use client";

import { useState } from "react";
import { QuickAssistEditor } from "./QuickAssistMatchAction";
import { canOpenQuickAssist, ASSIST_REVIEW_LABELS } from "@/src/services/match/QuickAssistForm";
import { getAssistReviewState, type AssistMatch, type AssistReport } from "@/src/services/match/QuickAssistReview";
import {
  currentSessionItem, finishSessionItem, selectSessionItems, sessionItemKey, startAssistSession, summarizeSession,
  type AssistSession, type QuickAssistSessionItem, type SessionOutcome,
} from "@/src/services/match/QuickAssistSession";
import type { QuickAssistTarget } from "@/src/services/match/QuickAssistAdminApi";

type TeamNames = Readonly<Record<string, string>>;
export function makeQuickAssistSessionItem(match: AssistMatch, report: AssistReport | undefined,
  phase: QuickAssistTarget["phase"], activeSeasonId: string | undefined, teamNames: TeamNames, date?: string): QuickAssistSessionItem[] {
  if (!canOpenQuickAssist(match, report, activeSeasonId)) return [];
  let state: QuickAssistSessionItem["state"] = "pending";
  try { state = getAssistReviewState(report); } catch { /* Server inspection will reject invalid data. */ }
  const names = [teamNames[String(match.homeTeamId)], teamNames[String(match.awayTeamId)]].join(" – ");
  return [{ target: { phase, matchId: match.id, seasonId: match.seasonId }, teamNames,
    label: [date, names].filter(Boolean).join(" · "), state }];
}

const primary = "min-h-11 rounded-xl bg-[#06142E] px-4 py-2 text-sm font-black text-white disabled:opacity-40";
const secondary = "min-h-10 rounded-xl border border-[#06142E]/15 bg-white px-3 py-2 text-xs font-bold";
const outcomeText: Record<SessionOutcome, string> = { completed: "Completati", in_progress: "Salvati in lavorazione", skipped: "Saltata · controllare lo stato in caso di errore" };

export default function QuickAssistSessionAction({ items }: { items: readonly QuickAssistSessionItem[] }) {
  const [includeCompleted, setIncludeCompleted] = useState(false);
  const [session, setSession] = useState<AssistSession | null>(null);
  const [selection, setSelection] = useState<ReadonlySet<string> | null>(null);
  const [stopped, setStopped] = useState(false);
  const available = selectSessionItems(items, includeCompleted);
  const selected = available.filter(item => selection === null || selection.has(sessionItemKey(item.target)));
  const current = session && !stopped ? currentSessionItem(session) : undefined;
  const summary = session ? summarizeSession(session) : null;

  function advance(target: QuickAssistTarget, outcome: SessionOutcome) {
    setSession(previous => previous ? finishSessionItem(previous, target, outcome) : previous);
  }
  function toggle(key: string) {
    setSelection(previous => {
      const next = new Set(previous ?? available.map(item => sessionItemKey(item.target)));
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }
  function closeSession() {
    // The editor already confirms discarding any unsaved changes.
    setStopped(true);
  }
  if (!items.length && !session) return null;
  return <section className="my-4 min-w-0 space-y-3 rounded-[20px] border border-[#06142E]/10 bg-white p-4 text-[#06142E]">
    <h2 className="text-sm font-black uppercase">Assist rapidi · sessione partite</h2>
    {!session && <>
      <p className="text-xs text-[#06142E]/65">Seleziona le partite della vista corrente. Aprile in sequenza, salvando una gara alla volta.</p>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={includeCompleted} onChange={event => { setIncludeCompleted(event.target.checked); setSelection(null); }}/>
        Includi assist già completati
      </label>
      {available.length ? <>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={secondary} onClick={() => setSelection(null)}>Seleziona tutte</button>
          <button type="button" className={secondary} onClick={() => setSelection(new Set())}>Deseleziona tutte</button>
        </div>
        <div className="max-h-64 space-y-1 overflow-y-auto rounded-xl border border-[#06142E]/10 p-2">
          {available.map(item => {
            const key = sessionItemKey(item.target);
            return <label key={key} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg bg-slate-50 p-2">
              <input type="checkbox" checked={selection === null || selection.has(key)} onChange={() => toggle(key)}/>
              <span className="min-w-0 flex-1 break-words text-sm font-bold">{item.label}<span className="block text-xs font-normal text-[#06142E]/60">{ASSIST_REVIEW_LABELS[item.state]}</span></span>
            </label>;
          })}
        </div>
        <button type="button" className={primary} disabled={!selected.length} onClick={() => { setStopped(false); setSession(startAssistSession(selected)); }}>
          Avvia sessione · {selected.length} {selected.length === 1 ? "partita" : "partite"}
        </button>
      </> : <p className="text-sm font-bold text-emerald-800">Nessun assist da completare nella vista corrente.</p>}
    </>}
    {session && summary && <>
      <div role="status" className="flex flex-wrap gap-3 text-xs font-bold">
        <span className="text-emerald-800">Completate: {summary.completed}</span>
        <span>In lavorazione: {summary.partial}</span>
        <span>Saltate: {summary.skipped}</span>
        <span>Rimanenti: {summary.remaining}</span>
      </div>
      {!current && <>
        <p className="text-sm font-bold">{stopped ? "Sessione interrotta" : "Sessione terminata"}. I salvataggi già confermati restano validi.</p>
        <ul className="max-h-64 space-y-2 overflow-y-auto text-xs">
          {session.results.map(result => <li key={sessionItemKey(result.item.target)} className="break-words rounded-lg bg-slate-50 p-2">
            {result.item.label} · <strong>{outcomeText[result.outcome]}</strong>
          </li>)}
        </ul>
        <button type="button" className={primary} onClick={() => { setSession(null); setStopped(false); setSelection(null); }}>Chiudi riepilogo</button>
      </>}
      {current && <QuickAssistEditor key={sessionItemKey(current.target)} target={current.target} teamNames={current.teamNames}
        session={{ position: session.results.length + 1, total: session.queue.length, label: current.label, onSkip: () => advance(current.target, "skipped") }}
        onClose={closeSession} onSaved={result => advance(current.target, result.state === "completed" ? "completed" : "in_progress")}/>}
    </>}
  </section>;
}
