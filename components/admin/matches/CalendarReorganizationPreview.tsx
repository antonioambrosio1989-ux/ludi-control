"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  prepareReorganization, validateReorganization,
  type ReorganizationInput, type ReorganizationPlan, type ReorganizationSearch,
} from "@/src/services/calendar/LudiCalendarReorganization";
import { auth } from "@/src/lib/firebase";
import { calendarValidationBaseline, parseCalendarValidationCommand, type CalendarValidationCommand, type CalendarValidationResult } from "@/src/services/calendar/CalendarReorganizationValidation";
import type { CalendarAssistedSearchCommand, CalendarAssistedSearchResult } from "@/src/services/calendar/CalendarAssistedSearch";
import type { CalendarApplyCommand, CalendarApplyResult, CalendarApplyReceipt } from "@/src/services/calendar/CalendarReorganizationApply";
import { LUDI_HISTORICAL_BYE_TEAM_ID as BYE } from "@/src/services/calendar/LudiHistoricalByes";

export type ReorganizationPreviewSnapshot = {
  input: ReorganizationInput;
  mode: "assisted" | "manual";
};

const empty = (): ReorganizationPlan => ({ moves: [], fixtures: [], replacedMatchIds: [] });
const button = "rounded-lg border border-[#06142E]/20 bg-white px-3 py-2 text-xs font-black uppercase text-[#06142E] disabled:opacity-40";
const field = "min-w-0 rounded-lg border border-[#06142E]/20 bg-white p-2 text-sm font-bold text-[#06142E]";

export default function CalendarReorganizationPreview({ snapshot, seasonId, teamNameById, onClose }: {
  seasonId: string;
  snapshot: ReorganizationPreviewSnapshot;
  teamNameById: ReadonlyMap<string, string>;
  onClose: () => void;
}) {
  const [mode, setMode] = useState(snapshot.mode);
  const [target, setTarget] = useState(String(snapshot.input.targetMatchweek));
  const [search, setSearch] = useState<ReorganizationSearch | null>(null);
  const [searchNotice, setSearchNotice] = useState<string[]>([]);
  const [rejectedCandidates, setRejectedCandidates] = useState(0);
  const autoSearchStarted = useRef(false);
  const [manual, setManual] = useState<ReorganizationPlan>(empty);
  const [searching, setSearching] = useState(false);
  const [weekFilter, setWeekFilter] = useState("");
  const [includeIncomplete, setIncludeIncomplete] = useState(!!snapshot.input.includeIncompleteWeeks);
  const [allowReplacements, setAllowReplacements] = useState(true);
  const [serverChecking, setServerChecking] = useState(false);
  const [serverCheck, setServerCheck] = useState<{ key: string; result: CalendarValidationResult; at: string } | null>(null);
  const [applying, setApplying] = useState(false);
  const [pendingApply, setPendingApply] = useState<string | null>(null);
  const [applyReceipt, setApplyReceipt] = useState<CalendarApplyReceipt | null>(null);
  const [applyMessage, setApplyMessage] = useState<string | null>(null);
  const currentInput = useMemo(() => ({ ...snapshot.input, targetMatchweek: Number(target), includeIncompleteWeeks: includeIncomplete }), [snapshot, target, includeIncomplete]);
  const model = useMemo(() => prepareReorganization(currentInput), [currentInput]);
  const baseline = useMemo(() => calendarValidationBaseline(currentInput), [currentInput]);
  const plan = mode === "manual" ? manual : search?.plan ?? null;
  const issues = useMemo(() => plan ? validateReorganization(model, plan) : [], [model, plan]);
  const command: CalendarValidationCommand | null = plan && (plan.moves.length + plan.fixtures.length + plan.replacedMatchIds.length > 0) ? {
    seasonId, targetMatchweek: currentInput.targetMatchweek, includeIncompleteWeeks: includeIncomplete, baseline, plan,
  } : null;
  const commandKey = command ? JSON.stringify(command) : "";
  const visibleServerCheck = serverCheck?.key === commandKey ? serverCheck : null;
  async function checkOnServer() {
    if (!command || issues.length || serverChecking || searching || applying || pendingApply || applyReceipt) return;
    const key = commandKey;
    setServerChecking(true); setServerCheck(null);
    try {
      const user = auth.currentUser;
      if (!user) throw new Error("Accesso amministratore richiesto.");
      const token = await user.getIdToken();
      const response = await fetch("/api/admin/calendar-reorganization/validate", {
        method: "POST", cache: "no-store", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: key,
      });
      const result = await response.json() as CalendarValidationResult;
      if (result.readOnly !== true || result.writeEnabled !== false || !["valid", "invalid", "stale", "blocked"].includes(result.status) ||
          !Array.isArray(result.issues) || result.issues.some(issue => typeof issue !== "string") || (result.status === "valid" && (result.issues.length !== 0 || result.sporting?.version !== "sporting-v1" || !Array.isArray(result.sporting.moves) || !Array.isArray(result.sporting.fixtures) || !Array.isArray(result.sporting.replacements))) || response.ok !== (result.status === "valid")) {
        throw new Error("Risposta server non riconosciuta. Nessuna modifica applicata.");
      }
      setServerCheck({ key, result, at: new Date().toLocaleTimeString("it-IT") });
    } catch (error) {
      setServerCheck({ key, result: { status: "blocked", readOnly: true, writeEnabled: false,
        issues: [error instanceof Error ? error.message : "Verifica server non disponibile."] }, at: new Date().toLocaleTimeString("it-IT") });
    } finally { setServerChecking(false); }
  }
  const canApply = !!command && !issues.length && visibleServerCheck?.result.status === "valid" &&
    visibleServerCheck.result.applyAvailable === true && !!visibleServerCheck.result.sporting && !serverChecking && !searching;
  async function saveOnServer(retry = false) {
    if (applying || applyReceipt) return;
    let body = pendingApply;
    if (!retry) {
      if (!canApply || !command || !visibleServerCheck?.result.sporting || pendingApply) return;
      if (!window.confirm("EMULATORE DEMO: applicare tutti gli spostamenti, le sostituzioni non disputate e i nuovi incontri della proposta verificata? I nuovi incontri saranno da programmare.")) return;
      const payload: CalendarApplyCommand = { validation: command, reviewedSporting: JSON.stringify(visibleServerCheck.result.sporting) };
      body = JSON.stringify(payload);
    }
    if (!body) return;
    setPendingApply(body); setApplying(true); setApplyMessage(null);
    try {
      const user = auth.currentUser;
      if (!user) throw new Error("Accesso amministratore richiesto.");
      const token = await user.getIdToken();
      const response = await fetch("/api/admin/calendar-reorganization/apply", {
        method: "POST", cache: "no-store", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body,
      });
      const result = await response.json() as CalendarApplyResult;
      if (response.ok && result.status === "applied" && /^reorg-[a-f0-9]{64}$/.test(result.auditId) &&
          Array.isArray(result.movedMatchIds) && Array.isArray(result.removedMatchIds) && Array.isArray(result.createdMatchIds) &&
          Number.isSafeInteger(result.backups) && result.backups === result.movedMatchIds.length + result.removedMatchIds.length) {
        setApplyReceipt(result); setPendingApply(null); setServerCheck(null); return;
      }
      if (!response.ok && result.status !== "applied" && Array.isArray(result.issues) && result.issues.every(issue => typeof issue === "string")) {
        setApplyMessage(result.issues.join(" "));
        // If a previous request lost its response, keep its exact payload for an idempotent retry.
        if (!retry && [400, 401, 403, 405, 409, 413].includes(response.status)) { setPendingApply(null); setServerCheck(null); }
        return;
      }
      throw new Error("Risposta di salvataggio non verificabile.");
    } catch (error) {
      setApplyMessage(error instanceof Error ? error.message : "Esito del salvataggio non verificabile.");
    } finally { setApplying(false); }
  }
  const moves = new Map((plan?.moves ?? []).map(m => [m.matchId, m.toMatchweek]));
  const replaced = new Set(plan?.replacedMatchIds ?? []);
  const name = (id: string) => id === BYE ? "RIPOSO" : teamNameById.get(id) ?? id;
  const weeks = model.weeks.map(w => w.number);
  const selectWeek = (value: number, onChange: (value: number) => void) => (
    <select className={field} value={value} onChange={event => onChange(Number(event.target.value))} aria-label="Matchweek di destinazione">
      {weeks.map(w => <option key={w} value={w}>MW {w}</option>)}
    </select>
  );
  function changeTarget(value: string) {
    setTarget(value); setSearch(null); setSearchNotice([]); setRejectedCandidates(0); setManual(empty()); setWeekFilter("");
  }
  const runSearch = useCallback(async (deep = false) => {
    setSearching(true); setSearch(null); setSearchNotice([]); setRejectedCandidates(0); setServerCheck(null);
    try {
      const user = auth.currentUser;
      if (!user) throw new Error("Accesso amministratore richiesto.");
      const token = await user.getIdToken();
      const request: CalendarAssistedSearchCommand = { seasonId, targetMatchweek: currentInput.targetMatchweek,
        includeIncompleteWeeks: includeIncomplete, baseline, allowReplacements, deep };
      const response = await fetch("/api/admin/calendar-reorganization/search", { method: "POST", cache: "no-store",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(request) });
      const result = await response.json() as CalendarAssistedSearchResult;
      if (result.readOnly !== true || result.writeEnabled !== false || !["found", "none", "complete", "stale", "blocked"].includes(result.status) ||
          !Array.isArray(result.issues) || result.issues.some(issue => typeof issue !== "string") || !Number.isSafeInteger(result.rejectedCandidates) || result.rejectedCandidates < 0 ||
          response.ok !== ["found", "none", "complete"].includes(result.status)) throw new Error("Risposta ricerca server non riconosciuta.");
      if (result.status === "found" || result.status === "none") {
        const s = result.search;
        if (!s || typeof s.truncated !== "boolean" || typeof s.minimumChangesProven !== "boolean" || typeof s.tieBreakProven !== "boolean" ||
            !Number.isSafeInteger(s.visited) || s.visited < 0 || !Number.isSafeInteger(s.maxChanges) || s.maxChanges < 0 ||
            (result.status === "found" ? !s.plan : s.plan !== null)) throw new Error("Proposta server non riconosciuta.");
        if (s.plan) parseCalendarValidationCommand({ seasonId, targetMatchweek: currentInput.targetMatchweek, includeIncompleteWeeks: includeIncomplete, baseline, plan: s.plan });
        setSearch(s);
      }
      setSearchNotice(result.issues); setRejectedCandidates(result.rejectedCandidates);
    } catch (error) {
      setSearchNotice([error instanceof Error ? error.message : "Ricerca server non disponibile."]);
    } finally { setSearching(false); }
  }, [seasonId, currentInput.targetMatchweek, includeIncomplete, baseline, allowReplacements]);
  // The generator opens this panel automatically after an ordinary pairing failure.
  // Wait until mount; Strict Mode cleanup cancels the first timer before the actual request.
  useEffect(() => {
    if (snapshot.mode !== "assisted" || autoSearchStarted.current || model.errors.length) return;
    const timer = window.setTimeout(() => { autoSearchStarted.current = true; void runSearch(); }, 0);
    return () => window.clearTimeout(timer);
  }, [snapshot.mode, model.errors.length, runSearch]);
  function moveMatch(id: string, from: number, to: number) {
    setManual(prev => ({ ...prev, moves: [...prev.moves.filter(m => m.matchId !== id), ...(from === to ? [] : [{ matchId: id, toMatchweek: to }])] }));
  }
  function toggleReplacement(id: string) {
    setManual(prev => ({ ...prev, moves: prev.moves.filter(m => m.matchId !== id),
      replacedMatchIds: prev.replacedMatchIds.includes(id) ? prev.replacedMatchIds.filter(m => m !== id) : [...prev.replacedMatchIds, id] }));
  }
  function addFixture() {
    setManual(prev => ({ ...prev, fixtures: [...prev.fixtures, { matchweek: model.target, homeTeamId: "", awayTeamId: "" }] }));
  }
  return (
    <section className="space-y-4 rounded-2xl border border-[#06142E]/15 bg-white p-4 sm:p-5">
      <fieldset disabled={applying || !!pendingApply || !!applyReceipt} className="min-w-0 space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-lg font-black uppercase text-[#06142E]">Riorganizza Matchweek</h2>
          <p className="mt-1 text-xs font-bold text-[#06142E]/60">Ricerca assistita e verifica sportiva sul server. Nessuno spostamento viene applicato senza conferma esplicita.</p>
        </div>
        <button type="button" className={button} disabled={searching} onClick={onClose}>Chiudi</button>
      </header>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={button} aria-pressed={mode === "assisted"} disabled={searching} onClick={() => setMode("assisted")}>Assistita</button>
        <button type="button" className={button} aria-pressed={mode === "manual"} disabled={searching} onClick={() => setMode("manual")}>Manuale</button>
        <label className="flex items-center gap-2 text-xs font-bold text-[#06142E]">Matchweek da completare
          <input type="number" min="1" max="100" step="1" value={target} disabled={searching} onChange={e => changeTarget(e.target.value)} className={`${field} w-24`} />
        </label>
      </div>
      <p className="text-xs font-bold text-[#06142E]/65">Perimetro: {model.format === "first" ? "girone di andata" : model.format === "return" ? "girone di ritorno" : model.format === "single" ? "sola andata" : "formato legacy non configurato: nessun nuovo accoppiamento ripetuto"}. Non si spostano gare tra gironi.</p>
      {(model.incompleteWeeks.length > 0 || includeIncomplete) && <label className="flex items-start gap-2 text-xs font-bold text-[#06142E]">
        <input type="checkbox" checked={includeIncomplete} disabled={searching} onChange={e => { setIncludeIncomplete(e.target.checked); setManual(empty()); setSearch(null); setSearchNotice([]); setRejectedCandidates(0); }} />
        Includi anche giornate precedenti incomplete compatibili ({model.incompleteWeeks.join(", ") || "nessuna"}), completandole nella bozza senza inventare riposi storici.
      </label>}
      {model.errors.length > 0 && <div role="alert" className="rounded-lg bg-red-50 p-3 text-xs font-bold text-red-800">{model.errors.join(" ")}</div>}
      {mode === "assisted" && <div className="space-y-2">
        <label className="flex items-start gap-2 text-xs font-bold text-[#06142E]">
          <input type="checkbox" checked={allowReplacements} disabled={searching} onChange={e => { setAllowReplacements(e.target.checked); setSearch(null); setSearchNotice([]); setRejectedCandidates(0); }} />
          Consenti anche proposte di sostituzione di gare non disputate, non pubblicate e senza risultato. Nessuna eliminazione senza conferma e verifica server.
        </label>
        <button type="button" className="ludi-button-primary min-h-11 w-full disabled:opacity-40" disabled={searching || serverChecking || model.errors.length > 0} onClick={() => void runSearch()}>{searching ? "Ricerca in corso..." : "Cerca riorganizzazione"}</button>
        {searchNotice.length > 0 && <div role="status" className="rounded-lg bg-slate-50 p-3 text-xs font-bold text-[#06142E]">{searchNotice.map((notice, index) => <p key={index}>{notice}</p>)}</div>}
        {rejectedCandidates > 0 && <p className="text-xs font-bold text-[#06142E]/65">Proposte scartate per vincoli sportivi o riferimenti: {rejectedCandidates}.</p>}
        {search && <div className="space-y-1 rounded-lg bg-slate-50 p-3 text-xs font-bold text-[#06142E]">
          <p>{search.plan ? `${search.plan.moves.length} spostamenti, ${search.plan.replacedMatchIds.length} sostituzioni proposte, ${search.plan.fixtures.length} nuovi incontri/riposi da definire.` : "Nessuna soluzione trovata nei vincoli e nel budget disponibili."}</p>
          {search.plan && search.minimumChangesProven && <p>Numero minimo di partite esistenti coinvolte dimostrato tra le soluzioni ammissibili nel perimetro selezionato.</p>}
          {search.truncated && <p>Ricerca limitata (massimo {search.maxChanges} partite esistenti coinvolte e budget di calcolo). Possono esistere ulteriori soluzioni; la modalità manuale resta disponibile.</p>}
          {!search.plan && !search.truncated && <p>Nessuna soluzione ammissibile trovata nel perimetro selezionato, inclusi i vincoli sportivi.</p>}
          {search.truncated && <button type="button" className={button} disabled={searching || serverChecking} onClick={() => void runSearch(true)}>Ricerca approfondita</button>}
          {search.plan && !search.tieBreakProven && <p>Preferenze secondarie non completamente esplorate.</p>}
          {search.plan && <p>Proposta verificata sui vincoli sportivi al momento della ricerca. Prima di salvarla è necessaria una nuova verifica server. Programmazione e pubblicazione mantengono i propri controlli Games.</p>}
          {search.plan && <button type="button" className={button} onClick={() => { setManual({ moves: search.plan!.moves.map(m => ({...m})), fixtures: search.plan!.fixtures.map(f => ({...f})), replacedMatchIds: [...search.plan!.replacedMatchIds] }); setMode("manual"); }}>Modifica proposta manualmente</button>}
        </div>}
      </div>}
      {mode === "manual" && <div className="space-y-3">
        <p className="text-xs font-bold text-[#06142E]/70">Cambia la Matchweek delle partite esistenti senza cambiare squadre, data, ora o risultato. Puoi completare la bozza con nuovi accoppiamenti da programmare. Le incongruenze temporanee sono ammesse soltanto nella bozza.</p>
        <label className="flex flex-wrap items-center gap-2 text-xs font-bold text-[#06142E]">Filtra giornata originaria
          <select className={field} value={weekFilter} onChange={e => setWeekFilter(e.target.value)}>
            <option value="">Tutte</option>{weeks.map(w => <option key={w} value={String(w)}>MW {w}</option>)}
          </select>
        </label>
        <div className="max-h-[420px] space-y-2 overflow-y-auto">
          {model.movable.filter(e => !weekFilter || e.week === Number(weekFilter)).map(e => (
            <div key={e.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#06142E]/10 p-2">
              <div className="min-w-0 flex-1 text-xs font-bold text-[#06142E]">
                <p>{name(e.a)} – {name(e.b)}</p>
                <p className="text-[#06142E]/55">MW {e.week} · {e.status} · {e.date} {e.time}{e.homeScore !== undefined && e.awayScore !== undefined ? ` · ${e.homeScore}–${e.awayScore}` : ""}</p>
              </div>
              {replaced.has(e.id) ? <span className="text-xs font-black text-amber-800">Sostituzione proposta</span> : selectWeek(moves.get(e.id) ?? e.week, to => moveMatch(e.id,e.week,to))}
              {e.canReplace && <button type="button" className={button} onClick={() => toggleReplacement(e.id)}>{replaced.has(e.id) ? "Ripristina gara" : "Proponi sostituzione"}</button>}
            </div>
          ))}
          {model.movable.length === 0 && <p className="text-xs text-[#06142E]/60">Nessuna partita esistente modificabile nel perimetro selezionato.</p>}
        </div>
        <div className="space-y-2">
          <h3 className="text-xs font-black uppercase text-[#06142E]">Nuovi accoppiamenti da programmare</h3>
          {manual.fixtures.map((f,i) => {
            const update = (patch: Partial<typeof f>) => setManual(prev => ({ ...prev, fixtures: prev.fixtures.map((row,index) => index === i ? {...row,...patch} : row) }));
            return <div key={i} className="grid grid-cols-2 gap-2 rounded-lg border border-[#06142E]/10 p-2 sm:grid-cols-4">
              {selectWeek(f.matchweek, w => update({matchweek:w}))}
              <select aria-label="Squadra casa" className={field} value={f.homeTeamId} onChange={e => update({homeTeamId:e.target.value})}><option value="">Casa</option>{model.teams.map(t => <option key={t} value={t}>{name(t)}</option>)}</select>
              <select aria-label="Squadra trasferta" className={field} value={f.awayTeamId} onChange={e => update({awayTeamId:e.target.value})}><option value="">Trasferta</option>{model.teams.map(t => <option key={t} value={t}>{name(t)}</option>)}{model.teams.length % 2 === 1 && <option value={BYE}>RIPOSO</option>}</select>
              <button type="button" className={button} onClick={() => setManual(prev => ({ ...prev, fixtures: prev.fixtures.filter((_,index) => index !== i) }))}>Rimuovi</button>
            </div>;
          })}
          <button type="button" className={button} disabled={!weeks.includes(model.target)} onClick={addFixture}>Aggiungi accoppiamento</button>
          <button type="button" className={`${button} ml-2`} onClick={() => setManual(empty())}>Azzera bozza</button>
        </div>
      </div>}
      {plan && <div className="space-y-2 rounded-lg border border-[#06142E]/15 p-3 text-xs font-bold text-[#06142E]">
        <h3 className="font-black uppercase">Riepilogo spostamenti ({plan.moves.length})</h3>
        {plan.moves.map(m => { const e = model.movable.find(row => row.id === m.matchId); return <p key={m.matchId}>{e ? `${name(e.a)} – ${name(e.b)}: MW ${e.week} → MW ${m.toMatchweek} (${e.status}${e.homeScore !== undefined && e.awayScore !== undefined ? ` · ${e.homeScore}–${e.awayScore}` : ""})` : m.matchId}</p>; })}
        {plan.replacedMatchIds.map(id => { const e = model.movable.find(row => row.id === id); return <p className="text-amber-800" key={`replace-${id}`}>Sostituzione proposta · {e ? `MW ${e.week}: ${name(e.a)} – ${name(e.b)}` : id} (gara non disputata)</p>; })}
        {plan.fixtures.map((f,i) => <p key={i}>Nuovo · MW {f.matchweek}: {name(f.homeTeamId) || "?"} – {name(f.awayTeamId) || "?"} · da programmare</p>)}
        {(plan.moves.length > 0 || plan.replacedMatchIds.length > 0 || plan.fixtures.length > 0) && <details className="rounded-lg bg-slate-50 p-2">
          <summary className="cursor-pointer font-bold">Composizione delle giornate coinvolte</summary>
          {[...new Set([model.target, ...plan.moves.flatMap(m => [m.toMatchweek, model.movable.find(e => e.id === m.matchId)?.week ?? m.toMatchweek]), ...plan.replacedMatchIds.map(id => model.movable.find(e => e.id === id)?.week ?? model.target), ...plan.fixtures.map(f => f.matchweek)])].sort((a,b) => a-b).map(w => <div key={w} className="mt-2 border-t border-[#06142E]/10 pt-2">
            <p className="font-black">MW {w}</p>
            {model.movable.filter(e => !replaced.has(e.id) && (moves.get(e.id) ?? e.week) === w).map(e => <p key={e.id}>{name(e.a)} – {name(e.b)}{moves.has(e.id) ? ` · spostata da MW ${e.week}` : ""}{e.homeScore !== undefined && e.awayScore !== undefined ? ` · ${e.homeScore}–${e.awayScore}` : ""}</p>)}
            {model.weeks.find(row => row.number === w)?.byeTeam && <p>{name(model.weeks.find(row => row.number === w)!.byeTeam!)} · riposo storico preservato</p>}
            {plan.fixtures.filter(f => f.matchweek === w).map((f,i) => <p key={`new-${i}`}>{name(f.homeTeamId) || "?"} – {name(f.awayTeamId) || "?"} · nuovo</p>)}
          </div>)}
        </details>}
        {issues.length ? <div role="alert" className="space-y-1 rounded-lg bg-red-50 p-2 text-red-800"><p>Bozza non valida:</p>{issues.map(e => <p key={e}>{e}</p>)}</div> : <p className="rounded-lg bg-green-50 p-2 text-green-800">Bozza coerente con i vincoli locali del calendario.</p>}
      </div>}
      {model.lockedWeeks.length > 0 && <details className="rounded-lg bg-slate-50 p-3 text-xs text-[#06142E]/75"><summary className="cursor-pointer font-bold">Giornate protette ({model.lockedWeeks.length})</summary>{model.lockedWeeks.map(w => <p className="mt-1" key={w.matchweek}>MW {w.matchweek}: {w.reason}</p>)}</details>}
      <div className="space-y-2 rounded-lg border border-[#06142E]/15 p-3 text-xs font-bold text-[#06142E]">
        <button type="button" className="ludi-button-primary min-h-11 w-full disabled:opacity-40"
          disabled={!command || issues.length > 0 || searching || serverChecking} onClick={() => void checkOnServer()}>
          {serverChecking ? "Verifica server in corso..." : "Verifica sul server"}
        </button>
        <p>Il server rilegge il calendario, i ritiri, i registri disciplinari, le pubblicazioni e i riferimenti Games. Verifica anche le giornate sportive dei nuovi incontri. Non effettua salvataggi.</p>
        {visibleServerCheck && <div role="status" className={`space-y-1 rounded-lg p-2 ${visibleServerCheck.result.status === "valid" ? "bg-green-50 text-green-800" : "bg-red-50 text-red-800"}`}>
          <p>{visibleServerCheck.result.status === "valid" ? "Calendario e proiezione sportiva verificati dal server." : "Verifica server non superata."} · {visibleServerCheck.at}</p>
          {visibleServerCheck.result.issues.map(issue => <p key={issue}>{issue}</p>)}
          {visibleServerCheck.result.status === "valid" && visibleServerCheck.result.sporting && <div className="space-y-2">
            <p>Giornate sportive protette fino alla MW {visibleServerCheck.result.sporting.protectedThrough}.</p>
            {visibleServerCheck.result.sporting.moves.map(move => <p key={move.matchId}>Partita {move.matchId}: calendario MW {move.fromCalendarMatchweek} → {move.calendarMatchweek}; sportiva MW {move.sportingMatchweek} invariata.</p>)}
            {visibleServerCheck.result.sporting.fixtures.map((fixture, index) => <p key={`${fixture.homeTeamId}-${fixture.awayTeamId}-${index}`}>{name(fixture.homeTeamId)} / {name(fixture.awayTeamId)}: calendario MW {fixture.calendarMatchweek}, {fixture.calendarRecovery ? "recupero nuovo, nessuna giornata storica" : `sportiva MW ${fixture.sportingMatchweek}`}.</p>)}
            <p>Esito riferito alla bozza e al momento della lettura; il server ripeterà tutti i controlli in transazione prima del salvataggio.</p>
          </div>}
        </div>}
      </div>
      </fieldset>
      {!applyReceipt && !pendingApply && <div className="space-y-2">
        {canApply ? <button type="button" className="ludi-button-primary min-h-11 w-full disabled:opacity-40" disabled={applying} onClick={() => void saveOnServer()}>Conferma e salva</button> : <p className="rounded-lg bg-amber-50 p-3 text-xs font-bold text-amber-900">Salvataggio disponibile soltanto dopo una verifica server valida e con ambiente di scrittura autorizzato.</p>}
      </div>}
      {applyMessage && <p role="alert" className="rounded-lg bg-red-50 p-3 text-xs font-bold text-red-800">{applyMessage}</p>}
      {pendingApply && !applyReceipt && <div className="space-y-2 rounded-lg bg-amber-50 p-3 text-xs font-bold text-amber-900">
        <p>{applying ? "Salvataggio atomico in corso..." : "Esito da verificare. La bozza resta bloccata: ripeti la stessa richiesta senza creare una seconda riorganizzazione."}</p>
        <button type="button" className={button} disabled={applying} onClick={() => void saveOnServer(true)}>Riprova la stessa richiesta</button>
      </div>}
      {applyReceipt && <div role="status" className="space-y-2 rounded-lg bg-green-50 p-3 text-xs font-bold text-green-800">
        <p>{applyReceipt.replayed ? "Salvataggio già registrato, nessuna duplicazione." : "Riorganizzazione salvata."}</p>
        <p>{applyReceipt.movedMatchIds.length} spostamenti · {applyReceipt.removedMatchIds.length} sostituzioni · {applyReceipt.createdMatchIds.length} nuovi incontri/riposi · {applyReceipt.backups} backup.</p>
        <p className="break-all">Registro: {applyReceipt.auditId}</p>
        <button type="button" className={button} onClick={() => window.location.reload()}>Aggiorna calendario</button>
      </div>}
    </section>
  );
}
