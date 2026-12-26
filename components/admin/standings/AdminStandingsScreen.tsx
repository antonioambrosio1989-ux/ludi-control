"use client";

import { useRef, useState, type FormEvent } from "react";
import { Plus, Save, Trash2 } from "lucide-react";
import AppShell from "@/components/ui/AppShell";
import StandingsPenaltyPanel from "./StandingsPenaltyPanel";
import { useCompetition } from "@/src/contexts/CompetitionContext";
import { useSeasons } from "@/src/hooks/useSeasons";
import { useSeasonTeams } from "@/src/hooks/useSeasonTeams";
import type { Season } from "@/src/types/Season";
import {
  legacyStandingObjectives, validateStandingsPresentation,
  MAX_STANDING_OBJECTIVES, MAX_STANDING_NOTES, MAX_STANDING_LABEL_LENGTH, MAX_STANDING_NOTE_LENGTH,
  type StandingObjective, type StandingsPresentation,
} from "@/src/services/standings/StandingsPresentation";
import { saveStandingsPresentation } from "@/src/services/standings/FirebaseStandingsPresentationRepository";

type EditableObjective = StandingObjective & { key: number };
type EditableNote = { key: number; text: string };
const fieldClass = "min-h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-[#06142E] outline-none focus:border-[#0B5FFF]";
const addClass = "flex w-full min-h-12 items-center justify-center gap-2 rounded-xl border-2 border-dashed border-slate-300 px-3 py-3 text-xs font-black uppercase tracking-wide text-[#06142E] transition hover:bg-slate-50 disabled:opacity-40";

export default function AdminStandingsScreen() {
  const { activeCompetitions, selectedCompetition, selectedCompetitionId, setSelectedCompetitionId, isLoading: competitionLoading, error: competitionError, primaryColor } = useCompetition();
  const { filteredSeasons, isLoading: seasonsLoading, error: seasonsError } = useSeasons(selectedCompetitionId);
  const [requestedSeasonId, setRequestedSeasonId] = useState("");
  const seasons = filteredSeasons.filter((season) => season.competitionId === selectedCompetitionId);
  const season = seasons.find((item) => item.id === requestedSeasonId)
    ?? seasons.find((item) => item.isCurrent && item.status === "active") ?? seasons[0];
  const { entries, isLoading: teamsLoading, error: teamsError } = useSeasonTeams(season?.id);
  const teamCount = new Set(entries.map((entry) => entry.teamId)).size;
  const error = competitionError || seasonsError || teamsError;
  const loading = competitionLoading || seasonsLoading || teamsLoading;

  return (
    <AppShell>
      <header className="mb-5">
        <p className="text-[10px] font-black uppercase tracking-[0.18em] text-[#06142E]/40">Gestione competizione</p>
        <h1 className="mt-1 text-2xl font-black uppercase text-[#06142E] sm:text-3xl">Gestione classifica</h1>
        <p className="mt-1 text-sm font-medium text-[#06142E]/60">Configura obiettivi, colori e note della legenda pubblica per ogni stagione.</p>
      </header>
      <section className="mb-4 grid gap-3 rounded-2xl border border-slate-200 bg-white p-4 sm:grid-cols-2">
        <label className="grid gap-1 text-xs font-bold">
          Competizione
          <select className={fieldClass} value={selectedCompetitionId ?? ""} disabled={competitionLoading} onChange={(event) => { setRequestedSeasonId(""); setSelectedCompetitionId(event.target.value); }}>
            <option value="" disabled>Seleziona competizione</option>
            {activeCompetitions.map((competition) => <option key={competition.id} value={competition.id}>{competition.name}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-xs font-bold">
          Stagione
          <select className={fieldClass} value={season?.id ?? ""} disabled={seasonsLoading || !seasons.length} onChange={(event) => setRequestedSeasonId(event.target.value)}>
            <option value="" disabled>Seleziona stagione</option>
            {seasons.map((item) => <option key={item.id} value={item.id}>{item.name}{item.isCurrent ? " (attuale)" : ""}</option>)}
          </select>
        </label>
      </section>
      {error ? <p role="alert" className="rounded-xl bg-red-50 p-4 text-sm text-red-700">{error}</p>
        : loading ? <p className="rounded-xl bg-white p-5 text-center text-sm font-semibold text-slate-500">Caricamento configurazione classifica...</p>
        : season && selectedCompetitionId ? (
          <>
          <StandingsEditor key={season.id} season={season} competitionId={selectedCompetitionId} competitionName={selectedCompetition?.name ?? selectedCompetitionId} teamCount={teamCount} primaryColor={primaryColor} />
          {season.isCurrent && season.status === "active" && !season.regularSeasonClosed && <StandingsPenaltyPanel key={season.id+":"+selectedCompetitionId} seasonId={season.id} competitionId={selectedCompetitionId}/>}
          </>
        ) : <p className="rounded-xl bg-white p-5 text-center text-sm font-semibold text-slate-500">Nessuna stagione disponibile.</p>}
    </AppShell>
  );
}

function StandingsEditor({ season, competitionId, competitionName, teamCount, primaryColor }: {
  season: Season; competitionId: string; competitionName: string; teamCount: number; primaryColor: string;
}) {
  // La chiave della stagione impedisce di trasferire righe non salvate ad altre stagioni.
  // Per le stagioni legacy l'editor parte dalle fasce gia visibili in Ludi OS.
  const [baseline, setBaseline] = useState<StandingsPresentation | undefined>(season.standingsPresentation);
  const [objectives, setObjectives] = useState<EditableObjective[]>(() =>
    (season.standingsPresentation?.objectives ?? legacyStandingObjectives(competitionId, teamCount))
      .map((objective, index) => ({ ...objective, key: index + 1 })),
  );
  const [notes, setNotes] = useState<EditableNote[]>(() =>
    (season.standingsPresentation?.notes ?? []).map((text, index) => ({ key: index + 1, text })),
  );
  const nextKey = useRef(1000);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const positions = Array.from({ length: teamCount }, (_, index) => index + 1);
  const changedExternally = JSON.stringify(season.standingsPresentation) !== JSON.stringify(baseline);
  const draft: StandingsPresentation = {
    version: 1,
    objectives: objectives.map(({ label, from, to, color }) => ({ label, from, to, color })),
    notes: notes.map((note) => note.text).filter((text) => text.trim()),
  };
  let validationError = "";
  try { validateStandingsPresentation(draft, teamCount); }
  catch (cause) { validationError = cause instanceof Error ? cause.message : "Configurazione non valida."; }

  function updateObjective(key: number, patch: Partial<StandingObjective>) {
    setSuccess(""); setError("");
    setObjectives((items) => items.map((item) => item.key === key ? { ...item, ...patch } : item));
  }
  function addObjective() {
    const available = positions.find((position) => !objectives.some((item) => position >= item.from && position <= item.to)) ?? 1;
    const key = ++nextKey.current;
    setSuccess(""); setError("");
    setObjectives((items) => [...items, { key, label: "", from: available, to: available, color: /^#[0-9a-f]{6}$/i.test(primaryColor) ? primaryColor : "#2563EB" }]);
  }
  function addNote() {
    const key = ++nextKey.current;
    setSuccess(""); setError("");
    setNotes((items) => [...items, { key, text: "" }]);
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || validationError) return;
    setSaving(true); setError(""); setSuccess("");
    try {
      const presentation = await saveStandingsPresentation({ seasonId: season.id, competitionId, expected: baseline, presentation: draft });
      setBaseline(presentation);
      setSuccess("Configurazione salvata. La legenda pubblica si aggiornera al prossimo caricamento.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Salvataggio non riuscito.");
    } finally { setSaving(false); }
  }

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
      <div className="mb-4 border-b border-slate-100 pb-3">
        <h2 className="text-lg font-black">{competitionName}</h2>
        <p className="text-xs font-medium text-slate-500">{season.name} · {teamCount} squadre iscritte</p>
        {baseline === undefined && <p className="mt-2 text-xs text-slate-500">Sono proposte le fasce attuali. Modificale liberamente o aggiungi una nota. La legenda pubblica resta invariata fino al salvataggio.</p>}
      </div>
      <form onSubmit={save}>
        <fieldset disabled={saving} className="min-w-0 space-y-3">
          {objectives.map((item, index) => (
            <div key={item.key} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-2 rounded-xl border border-slate-200 p-3 lg:grid-cols-[minmax(0,1fr)_110px_110px_112px_44px] lg:gap-3">
              <label className="col-span-3 grid gap-1 text-xs font-bold lg:col-span-1">
                Traguardo {index + 1}
                <input className={fieldClass} value={item.label} maxLength={MAX_STANDING_LABEL_LENGTH} placeholder="Es. Spareggi" onChange={(event) => updateObjective(item.key, { label: event.target.value })} />
              </label>
              <label className="grid gap-1 text-xs font-bold">
                Posizione da
                <select className={fieldClass} value={item.from} onChange={(event) => updateObjective(item.key, { from: Number(event.target.value) })}>
                  {!positions.includes(item.from) && <option value={item.from}>{item.from} (non valida)</option>}
                  {positions.map((position) => <option key={position} value={position}>{position}</option>)}
                </select>
              </label>
              <label className="grid gap-1 text-xs font-bold">
                A
                <select className={fieldClass} value={item.to} onChange={(event) => updateObjective(item.key, { to: Number(event.target.value) })}>
                  {!positions.includes(item.to) && <option value={item.to}>{item.to} (non valida)</option>}
                  {positions.map((position) => <option key={position} value={position}>{position}</option>)}
                </select>
              </label>
              <label className="grid gap-1 text-xs font-bold">
                Colore
                <span className="flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 px-2">
                  <input aria-label={`Colore obiettivo ${index + 1}`} type="color" className="h-8 w-9 cursor-pointer border-0 bg-transparent p-0" value={item.color.toLowerCase()} onChange={(event) => updateObjective(item.key, { color: event.target.value.toUpperCase() })} />
                  <span className="hidden text-[10px] font-medium text-slate-500 sm:inline">{item.color.toUpperCase()}</span>
                </span>
              </label>
              <button type="button" title="Elimina obiettivo" aria-label={`Elimina obiettivo ${index + 1}`} className="col-span-3 flex min-h-11 items-center justify-center gap-2 rounded-xl border border-red-100 text-xs font-bold text-red-700 hover:bg-red-50 lg:col-span-1" onClick={() => { setSuccess(""); setError(""); setObjectives((items) => items.filter((objective) => objective.key !== item.key)); }}>
                <Trash2 size={17} /><span className="lg:hidden">Elimina obiettivo</span>
              </button>
            </div>
          ))}
          {teamCount === 0 && <p className="text-xs text-slate-500">Iscrivi le squadre alla stagione per poter configurare le posizioni.</p>}
          <button type="button" className={addClass} onClick={addObjective} disabled={teamCount === 0 || objectives.length >= MAX_STANDING_OBJECTIVES}><Plus size={18} /> Inserisci obiettivo</button>
          {notes.map((note, index) => (
            <div key={note.key} className="flex items-start gap-2 rounded-xl border border-slate-200 p-3">
              <label className="grid min-w-0 flex-1 gap-1 text-xs font-bold">
                Nota {index + 1}
                <textarea className={`${fieldClass} min-h-24 resize-y`} maxLength={MAX_STANDING_NOTE_LENGTH} value={note.text} placeholder="Es. In caso di arrivo a pari punti..." onChange={(event) => { const text = event.target.value; setSuccess(""); setError(""); setNotes((items) => items.map((item) => item.key === note.key ? { ...item, text } : item)); }} />
              </label>
              <button type="button" aria-label={`Elimina nota ${index + 1}`} className="mt-5 flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-red-100 text-red-700 hover:bg-red-50" onClick={() => { setSuccess(""); setError(""); setNotes((items) => items.filter((item) => item.key !== note.key)); }}><Trash2 size={17} /></button>
            </div>
          ))}
          <button type="button" className={addClass} onClick={addNote} disabled={notes.length >= MAX_STANDING_NOTES}><Plus size={18} /> Inserisci nota</button>
          <p className="text-xs text-slate-500">Le note sono informative e non modificano il calcolo della classifica. Le posizioni senza obiettivo non avranno una barretta colorata.</p>
          {validationError && <p role="status" className="rounded-lg bg-amber-50 p-3 text-xs font-semibold text-amber-800">{validationError}</p>}
          {changedExternally && !success && <p role="status" className="text-xs font-semibold text-amber-800">Configurazione aggiornata da un&apos;altra sessione. Riapri la sezione per ricaricarla.</p>}
          {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
          {success && <p role="status" className="rounded-lg bg-green-50 p-3 text-sm text-green-800">{success}</p>}
          <button type="submit" disabled={saving || Boolean(validationError)} className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-black uppercase text-white disabled:opacity-40" style={{ backgroundColor: primaryColor || "#06142E" }}><Save size={18} /> {saving ? "Salvataggio..." : "Salva classifica"}</button>
        </fieldset>
      </form>
      <div className="mt-5 border-t border-slate-100 pt-4">
        <h3 className="mb-3 text-xs font-black uppercase tracking-wide text-slate-500">Anteprima legenda Ludi OS</h3>
        <div className="space-y-2.5 rounded-xl border border-slate-200 p-4">
          {[...objectives].sort((a, b) => a.from - b.from).filter((item) => item.label.trim()).map((item) => (
            <div key={item.key} className="flex items-center gap-3">
              <span className="h-2.5 w-6 shrink-0 rounded-sm" style={{ backgroundColor: item.color }} />
              <span className="min-w-0 break-words text-xs font-semibold">{item.label}</span>
            </div>
          ))}
          {draft.notes.length > 0 && <div className={`${objectives.some((item) => item.label.trim()) ? "border-t border-slate-200 pt-2.5" : ""} space-y-2`}>
            {notes.filter((note) => note.text.trim()).map((note) => <p key={note.key} className="whitespace-pre-wrap break-words text-xs leading-relaxed text-slate-600">{note.text.trim()}</p>)}
          </div>}
          {!objectives.some((item) => item.label.trim()) && draft.notes.length === 0 && <p className="text-xs text-slate-500">Nessun obiettivo o nota.</p>}
        </div>
      </div>
    </section>
  );
}
