"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
  QuickAssistAdminApi, type QuickAssistTarget, type QuickAssistPreview, type QuickAssistSaved,
} from "@/src/services/match/QuickAssistAdminApi";
import { getAssistReviewState, type AssistMatch, type AssistReport, type AssistReviewState } from "@/src/services/match/QuickAssistReview";
import {
  ASSIST_REVIEW_LABELS, adjustAssist, assistFormDirty, canAdjustAssist, canOpenQuickAssist, getAssistFormEntries,
  getAssistTeamTotal, initialAssistValues, type AssistValues,
} from "@/src/services/match/QuickAssistForm";
import { FirebasePlayerRepository } from "@/src/services/player/FirebasePlayerRepository";
import { parseTemporaryGoalkeeperId, parseTemporaryLineupGuestId } from "@/src/services/match/TemporaryMatchPlayer";

type TeamNames = Readonly<Record<string, string>>;
type PlayerLabel = { name: string; note?: string; unresolved?: boolean };
type Names = ReadonlyMap<string, PlayerLabel>;
const stateColors: Record<AssistReviewState, string> = {
  pending: "border-amber-200 bg-amber-50 text-amber-900",
  in_progress: "border-blue-200 bg-blue-50 text-blue-900",
  completed: "border-emerald-200 bg-emerald-50 text-emerald-900",
};
const smallButton = "flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[#06142E]/15 bg-white text-xl font-black text-[#06142E] disabled:opacity-30";
const primaryButton = "min-h-11 rounded-xl bg-[#06142E] px-4 py-2 text-sm font-black text-white disabled:opacity-40";
const secondaryButton = "min-h-11 rounded-xl border border-[#06142E]/15 bg-white px-4 py-2 text-sm font-bold text-[#06142E] disabled:opacity-40";
const messageOf = (e: unknown) => e instanceof Error ? e.message : "Impossibile completare l'operazione.";

async function resolveNames(preview: QuickAssistPreview): Promise<Names> {
  const rows = await Promise.all(preview.rows.map(async row => {
    const temporary = parseTemporaryGoalkeeperId(row.playerId) ?? parseTemporaryLineupGuestId(row.playerId);
    if (temporary) return [row.playerId, { name: temporary.name, note: "Provvisorio / storico" }] as const;
    try {
      const player = await FirebasePlayerRepository.getById(row.playerId);
      const name = player && [player.lastName, player.firstName].filter(Boolean).join(" ").trim();
      if (name) return [row.playerId, { name }] as const;
    } catch { /* Missing/unavailable player is not silently assigned a guessed name. */ }
    return [row.playerId, { name: "Giocatore non identificato", note: row.playerId, unresolved: true }] as const;
  }));
  const names = new Map<string, PlayerLabel>(rows);
  const groups = new Map<string, string[]>();
  for (const row of preview.rows) {
    const label = names.get(row.playerId)!;
    if (label.unresolved) continue;
    const key = row.teamId + "\0" + label.name.toLocaleLowerCase("it");
    groups.set(key, [...(groups.get(key) ?? []), row.playerId]);
  }
  // Resolve same-team homonyms using the existing admin-only birth-year field when available.
  await Promise.all([...groups.values()].filter(ids => ids.length > 1).flatMap(ids => ids.map(async id => {
    const label = names.get(id)!;
    let year: number | undefined;
    if (!parseTemporaryGoalkeeperId(id) && !parseTemporaryLineupGuestId(id)) {
      try { year = (await FirebasePlayerRepository.getByIdWithPrivate(id))?.birthYear; } catch { /* identity suffix remains */ }
    }
    names.set(id, { ...label, note: [label.note, year ? String(year) : undefined, "ID " + id.slice(-8)].filter(Boolean).join(" · ") });
  })));
  return names;
}

export function QuickAssistEditor({ target, teamNames, onClose, onSaved, session }: {
  target: QuickAssistTarget;
  teamNames: TeamNames;
  onClose: () => void;
  onSaved: (result: QuickAssistSaved) => void;
  session?: { position: number; total: number; label: string; onSkip: () => void };
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const savingRef = useRef(false);
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{ attempt: number; preview: QuickAssistPreview; names: Names; values: AssistValues } | null>(null);
  const [loadError, setLoadError] = useState<{ attempt: number; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const active = loaded?.attempt === attempt ? loaded : null;
  const error = loadError?.attempt === attempt ? loadError.text : null;
  const loading = !active && !error;
  const dirty = Boolean(active && assistFormDirty(active.preview, active.values));
  const unknownNames = Boolean(active && [...active.names.values()].some(name => name.unresolved));
  const entries = active ? getAssistFormEntries(active.preview, active.values) : null;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => { if (dialog?.open) dialog.close(); };
  }, []);
  const { phase, matchId, seasonId } = target;
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const preview = await QuickAssistAdminApi.inspect({ phase, matchId, seasonId });
        const names = await resolveNames(preview);
        if (alive) setLoaded({ attempt, preview, names, values: initialAssistValues(preview.rows) });
      } catch (e) {
        if (alive) setLoadError({ attempt, text: messageOf(e) });
      }
    })();
    return () => { alive = false; };
  }, [attempt, phase, matchId, seasonId]);
  useEffect(() => {
    if (!dirty && !saving) return;
    const handle = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", handle);
    return () => window.removeEventListener("beforeunload", handle);
  }, [dirty, saving]);

  function requestClose() {
    if (savingRef.current) return;
    if (saveError && !window.confirm("Esito del salvataggio non verificato. Chiudere e controllare lo stato nel calendario?")) return;
    if (dirty && !window.confirm("Chiudere senza salvare le modifiche agli assist?")) return;
    onClose();
  }
  function skipMatch() {
    if (!session || savingRef.current) return;
    if (saveError && !window.confirm("Esito del salvataggio non verificato. Saltare comunque questa partita? Controlla lo stato prima di riprovare.")) return;
    if (dirty && !window.confirm("Saltare la partita e scartare i valori non salvati?")) return;
    session.onSkip();
  }
  function reload() {
    if (savingRef.current) return;
    if (dirty && !window.confirm("Ricaricare il tabellino e scartare i valori locali non salvati?")) return;
    setSaveError(null);
    setAttempt(n => n + 1);
  }
  function change(playerId: string, delta: -1 | 1) {
    if (savingRef.current || saveError) return;
    setLoaded(previous => previous?.attempt === attempt ? {
      ...previous, values: adjustAssist(previous.preview, previous.values, playerId, delta),
    } : previous);
  }
  async function save(state: "in_progress" | "completed") {
    if (!active || !entries || unknownNames || savingRef.current || saveError) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const result = await QuickAssistAdminApi.save(target, { expectedVersion: active.preview.version, state, entries });
      onSaved(result);
    } catch (e) {
      // The response might have been lost after a successful transaction. Require fresh inspection.
      setSaveError(messageOf(e) + " Ricarica lo stato prima di un nuovo salvataggio.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }
  return (
    <dialog ref={dialogRef} aria-labelledby={titleId}
      onCancel={event => { event.preventDefault(); requestClose(); }}
      className="fixed inset-0 m-auto max-h-[92dvh] w-[calc(100%_-_1rem)] max-w-xl overflow-y-auto rounded-[18px] border border-[#06142E]/10 bg-white p-0 text-[#06142E] shadow-2xl backdrop:bg-[#06142E]/60">
      <header className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-[#06142E]/10 bg-white p-4">
        <div className="min-w-0">
          <h2 id={titleId} className="text-lg font-black">Inserimento rapido assist</h2>
          {session && <p className="mt-1 break-words text-xs font-bold text-[#06142E]/65">Partita {session.position} di {session.total} · {session.label}</p>}
          {active && <p className="mt-1 break-words text-sm font-bold text-[#06142E]/65">
            {active.preview.teams.map(t => teamNames[t.teamId] ?? t.teamId).join(" – ")}
          </p>}
        </div>
        <button type="button" aria-label="Chiudi inserimento assist" disabled={saving} onClick={requestClose} className={smallButton}>×</button>
      </header>
      <div className="space-y-4 p-4">
        {loading && <p role="status" className="py-6 text-center text-sm font-bold text-[#06142E]/60">Caricamento tabellino e giocatori...</p>}
        {error && <div role="alert" className="space-y-3 rounded-xl bg-red-50 p-3 text-sm text-red-800">
          <p>{error}</p><button type="button" onClick={reload} className={secondaryButton}>Riprova</button>
        </div>}
        {active && <>
          <div className={`rounded-lg border px-3 py-2 text-xs font-bold ${stateColors[active.preview.state]}`}>
            Assist · {ASSIST_REVIEW_LABELS[active.preview.state]}
          </div>
          {unknownNames && <div role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-800">
            Alcuni nominativi non sono disponibili. Ricarica prima di salvare.
            <button type="button" onClick={reload} className={`mt-2 block ${secondaryButton}`}>Ricarica nominativi</button>
          </div>}
          {active.preview.teams.map(team => {
            const total = getAssistTeamTotal(active.preview, active.values, team.teamId);
            const rows = active.preview.rows.filter(r => r.teamId === team.teamId)
              .sort((a,b) => (active.names.get(a.playerId)?.name ?? a.playerId).localeCompare(active.names.get(b.playerId)?.name ?? b.playerId, "it") || a.playerId.localeCompare(b.playerId));
            return <section key={team.teamId} className="overflow-hidden rounded-xl border border-[#06142E]/10">
              <div className="flex items-center justify-between gap-3 bg-[#06142E] px-3 py-2 text-white">
                <h3 className="min-w-0 break-words text-sm font-black uppercase">{teamNames[team.teamId] ?? team.teamId}</h3>
                <span className={`shrink-0 rounded-full bg-white/15 px-2 py-1 text-xs font-bold tabular-nums ${total > team.maxAssists ? "text-red-200" : ""}`}>{total}/{team.maxAssists} assist</span>
              </div>
              <div className="grid grid-cols-[minmax(0,1fr)_2rem_7.5rem] items-center gap-2 bg-slate-50 px-3 py-2 text-xs font-bold text-[#06142E]/60">
                <span>Giocatore</span><span className="text-center">Gol</span><span className="text-center">Assist</span>
              </div>
              {rows.map(row => {
                const label = active.names.get(row.playerId);
                const name = label?.name ?? row.playerId;
                const count = active.values.get(row.playerId) ?? row.assists;
                return <div key={row.playerId} className="grid grid-cols-[minmax(0,1fr)_2rem_7.5rem] items-center gap-2 border-t border-[#06142E]/8 px-3 py-2">
                  <div className="min-w-0">
                    <p className="break-words text-sm font-bold">{name}</p>
                    {label?.note && <p className="break-all text-[10px] text-[#06142E]/55">{label.note}</p>}
                    {row.linkedAssists > 0 && <p className="text-[10px] text-[#06142E]/55">{row.linkedAssists} già associati a gol</p>}
                  </div>
                  <span className="text-center text-sm font-bold tabular-nums">{row.goals}</span>
                  <div className="flex items-center justify-between gap-1">
                    <button type="button" aria-label={`Riduci assist di ${name}`} className={smallButton}
                      disabled={saving || Boolean(saveError) || !canAdjustAssist(active.preview, active.values, row, -1)} onClick={() => change(row.playerId,-1)}>−</button>
                    <span aria-label={`Assist di ${name}`} className="text-center text-lg font-black tabular-nums">{count}</span>
                    <button type="button" aria-label={`Aumenta assist di ${name}`} className={smallButton}
                      disabled={saving || Boolean(saveError) || !canAdjustAssist(active.preview, active.values, row, 1)} onClick={() => change(row.playerId,1)}>+</button>
                  </div>
                </div>;
              })}
              {rows.length === 0 && <p className="p-3 text-sm text-[#06142E]/60">Nessun giocatore presente</p>}
            </section>;
          })}
          {!entries && <p role="alert" className="rounded-lg bg-amber-50 p-3 text-xs font-bold text-amber-900">Correggi i conteggi fuori limite prima di salvare.</p>}
          <p className="text-xs text-[#06142E]/65">Non tutti i gol devono avere un assist. Entrambi i salvataggi aggiornano il tabellino pubblicato; {session ? "Salva e prossima (o Salva e termina) segna la verifica come completata, anche con zero assist." : "Salva e chiudi segna la verifica come completata, anche con zero assist."}</p>
          {saveError && <div role="alert" className="space-y-2 rounded-xl bg-red-50 p-3 text-sm text-red-800">
            <p>{saveError}</p><button type="button" onClick={reload} className={secondaryButton}>Ricarica stato</button>
          </div>}
        </>}
      </div>
      {session && <div className="flex flex-wrap gap-2 px-4 pb-4">
        <button type="button" disabled={saving} onClick={skipMatch} className={secondaryButton}>Salta partita</button>
        <button type="button" disabled={saving} onClick={requestClose} className={secondaryButton}>Termina sessione</button>
      </div>}
      {active && <footer className="sticky bottom-0 z-10 grid gap-2 border-t border-[#06142E]/10 bg-white p-4 sm:grid-cols-2">
        <button type="button" disabled={saving || !entries || unknownNames || Boolean(saveError)} onClick={() => void save("in_progress")} className={secondaryButton}>{session ? (session.position === session.total ? "Salva parziale e termina" : "Salva parziale e passa") : "Salva in lavorazione"}</button>
        <button type="button" disabled={saving || !entries || unknownNames || Boolean(saveError)} onClick={() => void save("completed")} className={primaryButton}>{saving ? "Salvataggio..." : session ? (session.position === session.total ? "Salva e termina" : "Salva e prossima") : "Salva e chiudi"}</button>
      </footer>}
    </dialog>
  );
}

export default function QuickAssistMatchAction({ match, report, phase, activeSeasonId, teamNames }: {
  match: AssistMatch; report: AssistReport | undefined; phase: QuickAssistTarget["phase"];
  activeSeasonId?: string; teamNames: TeamNames;
}) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<QuickAssistSaved | null>(null);
  if (!canOpenQuickAssist(match, report, activeSeasonId)) return null;
  let state: AssistReviewState = "pending";
  try { state = getAssistReviewState(report); } catch { /* Server inspection will refuse malformed data. */ }
  if (saved && saved.version > report.version) state = saved.state;
  const target = { phase, matchId: match.id, seasonId: match.seasonId };
  return <div className={`mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border p-3 ${stateColors[state]}`}>
    <span role="status" className="text-xs font-bold">Assist · {ASSIST_REVIEW_LABELS[state]}</span>
    <button type="button" onClick={() => setOpen(true)} className="min-h-10 rounded-lg bg-[#06142E] px-3 py-2 text-xs font-black uppercase text-white">
      {state === "pending" ? "Inserisci assist" : state === "in_progress" ? "Continua assist" : "Modifica assist"}
    </button>
    {open && <QuickAssistEditor key={`${phase}:${match.seasonId}:${match.id}`} target={target} teamNames={teamNames}
      onClose={() => setOpen(false)} onSaved={result => { setSaved(result); setOpen(false); }}/>}
  </div>;
}
