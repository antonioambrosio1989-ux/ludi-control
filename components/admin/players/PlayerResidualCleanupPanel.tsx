"use client";

import { useEffect, useRef, useState } from "react";
import { auth } from "@/src/lib/firebase";
import PlayerCleanupSelectionPreview from "./PlayerCleanupSelectionPreview";
import PlayerCleanupAsyncPanel from "./PlayerCleanupAsyncPanel";
import PlayerCleanupAutonomousPanel, {type CleanupDraft} from "./PlayerCleanupAutonomousPanel";
import {
  type CleanupReviewEntry, type CleanupReviewReport, type CleanupFilter,
  CLEANUP_PAGE_SIZE, parseCleanupReviewReport, canSelectForReview, changeCleanupSelection,
  filterCleanupEntries, appearanceLabel, cleanupCollectionLabel, cleanupReasonLabel,
} from "@/src/services/player/PlayerCleanupReviewModel";

type Props = { competitionId: string | null | undefined; onDemoArchive?: (ids: string[]) => Promise<void>; autonomousDemo?: true | "async" | "production" };
const buttonClass = "rounded-xl border border-[#06142E]/15 bg-white px-3 py-2 text-xs font-bold text-[#06142E] disabled:cursor-not-allowed disabled:opacity-40";
const labels = { candidate:"Candidato", review:"Da verificare", protected:"Protetto" };
const colors = {candidate:"bg-emerald-50 text-emerald-800",review:"bg-amber-100 text-amber-800",protected:"bg-red-50 text-red-700"};
const phaseLabel = (phase: string) => phase === "finalStage" ? "Fasi finali" : "Regular season";
const rosterStatus = (status: string) => ({active:"Attivo",inactive:"Inattivo",withdrawn:"Ritirato",transferred:"Trasferito",roster:"In rosa"} as Record<string,string>)[status] ?? (status || "Non verificabile");
const dateLabel = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date) ? date.split("-").reverse().join("/") : date || "Data non disponibile";
const voteLabel = (vote: number | null) => vote === null ? "—" : vote.toLocaleString("it-IT",{maximumFractionDigits:2});

function Stat({label,value}:{label:string;value:string|number}) {
  return <div className="rounded-xl border border-[#06142E]/10 bg-white p-3">
    <p className="text-xl font-black tabular-nums text-[#06142E]">{value}</p>
    <p className="mt-1 text-[11px] font-semibold text-slate-600">{label}</p>
  </div>;
}

function PlayerInspection({entry:e}:{entry:CleanupReviewEntry}) {
  const groups = new Map<string,string[]>();
  for (const r of e.references) {
    const ids=groups.get(r.collection) ?? [];
    ids.push(r.id); groups.set(r.collection,ids);
  }
  return <div className="space-y-4 border-t border-[#06142E]/10 bg-slate-50 p-4">
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      <Stat label="Presenze complessive" value={appearanceLabel(e)}/>
      <Stat label="Presenze nei tabellini" value={e.publishedReportAppearances}/>
      <Stat label="Gol nei tabellini" value={e.goalsFromReports}/>
      <Stat label="Assist nei tabellini" value={e.assistsFromReports}/>
    </div>
    {e.knownAppearances !== e.upperAppearances && <p className="rounded-lg bg-amber-100 p-3 text-xs text-amber-900">Presenze stimate tra {e.knownAppearances} e {e.upperAppearances}: non è possibile distinguere con certezza i duplicati tra archivio e tabellini.</p>}
    <div>
      <h4 className="text-sm font-black text-[#06142E]">Esito dei controlli</h4>
      {e.reasons.length === 0 && e.reviewReasons.length === 0 ?
        <p className="mt-1 text-xs text-emerald-800">{canSelectForReview(e) ? "Nessun blocco rilevato nell’inventario E2. Candidato alla valutazione manuale, non autorizzato alla cancellazione." : "Profilo non selezionabile."}</p> :
        <ul className="mt-2 space-y-1">
          {e.reasons.map(reason=><li key={reason} className="rounded-lg bg-red-50 px-3 py-2 text-xs font-semibold text-red-800">Protetto · {cleanupReasonLabel(reason)}</li>)}
          {e.reviewReasons.map(reason=><li key={reason} className="rounded-lg bg-amber-100 px-3 py-2 text-xs font-semibold text-amber-900">Da verificare · {cleanupReasonLabel(reason)}</li>)}
        </ul>}
    </div>
    <div>
      <h4 className="text-sm font-black text-[#06142E]">Rose e squadre ({e.memberships.length})</h4>
      {e.memberships.length === 0 ? <p className="mt-1 text-xs text-slate-600">Nessun collegamento a rose rilevato.</p> :
        <div className="mt-2 space-y-2">{e.memberships.map((m,i)=><div key={i} className="rounded-lg border border-slate-200 bg-white p-3">
          <div className="flex flex-wrap justify-between gap-2"><p className="text-sm font-bold">{m.teamName || "Squadra non identificata"}</p><p className="text-xs font-semibold">{rosterStatus(m.status)}</p></div>
          <p className="mt-1 text-xs text-slate-600">{m.seasonName || "Stagione non identificata"} · {phaseLabel(m.phase)}</p>
        </div>)}</div>}
    </div>
    <div>
      <h4 className="text-sm font-black text-[#06142E]">Partite disputate ({e.matches.length})</h4>
      {e.matches.length === 0 ? <p className="mt-1 text-xs text-slate-600">Nessuna presenza certa in tabellini pubblicati.</p> :
        <div className="mt-2 overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full min-w-[690px] text-left text-xs">
            <thead className="bg-slate-100 text-slate-700"><tr>
              {["Data / Stagione","Partita","Fase","Gol","Assist","Amm.","Esp.","Voto","MVP"].map(h=><th key={h} scope="col" className="px-3 py-2 font-bold">{h}</th>)}
            </tr></thead>
            <tbody>{e.matches.map(m=><tr key={m.phase+":"+m.matchId} className="border-t border-slate-100">
              <td className="whitespace-nowrap px-3 py-2">{dateLabel(m.date)}<p className="text-slate-500">{m.seasonName}</p></td>
              <td className="px-3 py-2 font-semibold">{m.homeTeam || "?"} – {m.awayTeam || "?"}<p className="break-all font-normal text-[10px] text-slate-500">{m.matchId}</p></td>
              <td className="px-3 py-2">{phaseLabel(m.phase)}</td>
              <td className="px-3 py-2 tabular-nums">{m.goals}</td><td className="px-3 py-2 tabular-nums">{m.assists}</td>
              <td className="px-3 py-2 tabular-nums">{m.yellowCards}</td><td className="px-3 py-2 tabular-nums">{m.redCards}</td>
              <td className="px-3 py-2 tabular-nums">{voteLabel(m.vote)}</td><td className="px-3 py-2">{m.mvp ? "Sì" : "—"}</td>
            </tr>)}</tbody>
          </table>
        </div>}
    </div>
    <div>
      <h4 className="text-sm font-black text-[#06142E]">Archivio storico ({e.importedAppearances} presenze importate)</h4>
      {e.historical.length === 0 ? <p className="mt-1 text-xs text-slate-600">Nessuna statistica storica quantificata.</p> :
        <div className="mt-2 space-y-2">{e.historical.map(h=><div key={h.seasonId} className="flex flex-wrap justify-between gap-2 rounded-lg border border-slate-200 bg-white p-3 text-xs">
          <span className="font-bold">{h.seasonName}</span><span>{h.count} presenze · {h.goals} gol · {h.assists} assist</span>
        </div>)}</div>}
    </div>
    <div>
      <h4 className="text-sm font-black text-[#06142E]">Riferimenti rilevati ({e.references.length})</h4>
      {groups.size===0 ? <p className="mt-1 text-xs text-slate-600">Nessun riferimento rilevato nelle raccolte esaminate.</p> :
        <div className="mt-2 space-y-2">{[...groups].map(([collection,ids])=><details key={collection} className="rounded-lg border border-slate-200 bg-white p-3">
          <summary className="cursor-pointer text-xs font-bold">{cleanupCollectionLabel(collection)} · {ids.length}</summary>
          <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto">{ids.map((id,i)=><li key={i} className="break-all font-mono text-[11px] text-slate-600">{id}</li>)}</ul>
        </details>)}</div>}
    </div>
    <p className="break-all text-[11px] text-slate-500">ID giocatore: {e.playerId}</p>
  </div>;
}

/** Keyed by competition in the parent, so switching competition discards results and selection. */
export default function PlayerResidualCleanupPanel({competitionId,onDemoArchive,autonomousDemo}:Props) {
  const [draft,setDraft]=useState<CleanupDraft|null>(null);
  const [report,setReport]=useState<CleanupReviewReport|null>(null);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState("");
  const [filter,setFilter]=useState<CleanupFilter>("candidate");
  const [query,setQuery]=useState("");
  const [page,setPage]=useState(0);
  const [selected,setSelected]=useState<string[]>([]);
  const [expanded,setExpanded]=useState<string|null>(null);
  const active=useRef<AbortController|null>(null);
  useEffect(()=>()=>{active.current?.abort();},[]);
  const current=report?.competitionId===competitionId ? report : null;
  const entries=current?.entries ?? [];
  const visible=filterCleanupEntries(entries,filter,query,selected);
  const selectedIds=new Set(selected);
  const selectedEntries=entries.filter(e=>selectedIds.has(e.playerId)&&canSelectForReview(e));
  const pages=Math.max(1,Math.ceil(visible.length/CLEANUP_PAGE_SIZE));
  const currentPage=Math.min(page,pages-1);
  const pageEntries=visible.slice(currentPage*CLEANUP_PAGE_SIZE,(currentPage+1)*CLEANUP_PAGE_SIZE);

  async function analyze() {
    if (!competitionId || active.current) return;
    const controller=new AbortController();
    active.current=controller;
    setLoading(true); setDraft(null); setError(""); setReport(null); setSelected([]); setExpanded(null); setPage(0); setFilter("candidate"); setQuery("");
    try {
      const user=auth.currentUser;
      if (!user) throw new Error("Sessione scaduta. Accedi nuovamente.");
      const token=await user.getIdToken();
      if (controller.signal.aborted) return;
      const response=await fetch("/api/admin/player-residual-audit?"+new URLSearchParams({competitionId}),{
        method:"GET", cache:"no-store", headers:{Authorization:`Bearer ${token}`},signal:controller.signal,
      });
      if (!response.ok) {
        const code = (await response.json().catch(()=>({})))?.error;
        if (response.status===401 || response.status===403) throw new Error("Sessione non autorizzata. Accedi nuovamente come amministratore.");
        if (code==="AUDIT_LIMIT_EXCEEDED") throw new Error("Limite di lettura raggiunto. Analisi incompleta: nessun risultato utilizzabile.");
        throw new Error("Impossibile completare l’analisi. Nessun risultato utilizzabile.");
      }
      const result=parseCleanupReviewReport(await response.json(),competitionId);
      if (!controller.signal.aborted) setReport(result);
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Analisi non riuscita.");
    } finally {
      if (active.current===controller) {
        active.current=null;
        if (!controller.signal.aborted) setLoading(false);
      }
    }
  }

  return <section id="player-residual-cleanup" className="mb-5 rounded-[18px] border border-amber-200 bg-amber-50/60 p-4 sm:p-5" aria-labelledby="cleanup-heading">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 id="cleanup-heading" className="text-lg font-black uppercase text-[#06142E]">Residui giocatori</h2>
        <p className="mt-1 text-sm text-slate-600">Analizza i profili della competizione. Sono selezionabili solo i candidati senza blocchi rilevati e con al massimo 5 presenze complessive.</p>
      </div>
      <button type="button" disabled={!competitionId||loading} onClick={()=>void analyze()} className="min-h-11 w-full rounded-xl bg-[#06142E] px-4 py-3 text-xs font-black uppercase text-white disabled:opacity-40 sm:w-auto">
        {loading?"Analisi in corso…":current?"Rianalizza residui":"Analizza residui"}
      </button>
    </div>
    <p className="mt-3 text-xs font-semibold text-amber-900">{autonomousDemo==="production"?"Analizza e seleziona i residui. La scrittura richiede un piano verificato e la conferma.":onDemoArchive||autonomousDemo?"Demo isolata: soltanto dati sintetici. Una nuova analisi azzera la selezione.":"Sola diagnostica: nessun giocatore verrà cancellato. Una nuova analisi azzera la selezione."}</p>
    {loading && <p role="status" className="mt-4 rounded-lg bg-white p-4 text-sm text-slate-600">Controllo rose, partite, archivio e riconoscimenti… Attendi il completamento.</p>}
    {error && <p role="alert" className="mt-3 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>}
    {current && <div className="mt-4 space-y-4">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="Profili analizzati" value={current.counts.total}/>
        <Stat label="Candidati" value={current.counts.candidate}/>
        <Stat label="Da verificare" value={current.counts.review}/>
        <Stat label="Protetti" value={current.counts.protected}/>
      </div>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Filtra esiti">
        {([["candidate","Candidati"],["review","Da verificare"],["protected","Protetti"],["all","Tutti"],["selected",`Selezionati (${selectedEntries.length})`]] as const).map(([value,label])=>
          <button type="button" key={value} aria-pressed={filter===value} className={filter===value?"rounded-xl bg-[#06142E] px-3 py-2 text-xs font-bold text-white":buttonClass} onClick={()=>{setFilter(value);setPage(0);setExpanded(null);}}>{label}</button>)}
      </div>
      <input type="search" aria-label="Cerca nei risultati" value={query} onChange={evt=>{setQuery(evt.target.value);setPage(0);setExpanded(null);}} placeholder="Cerca nome, cognome o ID…" className="ludi-input bg-white"/>
      <p className="text-xs font-semibold text-slate-600" aria-live="polite">{visible.length} risultati · Apri un nominativo per ispezionarlo.</p>
      <div className="space-y-2">
        {pageEntries.map(e=>{
          const open=expanded===e.playerId, eligible=canSelectForReview(e);
          return <article key={e.playerId} className={`overflow-hidden rounded-xl border bg-white ${selectedIds.has(e.playerId)?"border-[#06142E] ring-1 ring-[#06142E]":"border-slate-200"}`}>
            <div className="flex items-center gap-3 p-3">
              <input type="checkbox" className="h-5 w-5 shrink-0 accent-[#06142E] disabled:opacity-35" checked={eligible&&selectedIds.has(e.playerId)} disabled={!eligible} aria-label={`Seleziona ${e.firstName} ${e.lastName}`} onChange={evt=>{const checked=evt.target.checked;setDraft(null);setSelected(prev=>changeCleanupSelection(entries,prev,e.playerId,checked));}}/>
              <button type="button" className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-2 text-left" aria-expanded={open} onClick={()=>setExpanded(open?null:e.playerId)}>
                <span className="min-w-0">
                  <span className="block break-words text-sm font-black text-[#06142E]">{e.lastName} {e.firstName}{e.birthYear? ` · ${e.birthYear}`:""}</span>
                  <span className="block text-xs text-slate-600">{appearanceLabel(e)} pres. · {e.goalsFromReports} gol · {e.assistsFromReports} assist nei tabellini</span>
                </span>
                <span className={`rounded-lg px-2 py-1 text-[11px] font-bold ${colors[e.category as keyof typeof colors]}`}>{labels[e.category as keyof typeof labels]}</span>
                <span className="text-xs font-bold text-[#06142E]">{open?"Chiudi":"Ispeziona"}</span>
              </button>
            </div>
            {open&&<PlayerInspection entry={e}/>}
          </article>;
        })}
        {visible.length===0&&<p className="rounded-lg bg-white p-4 text-sm text-slate-600">Nessun giocatore corrisponde al filtro selezionato.</p>}
      </div>
      {pages>1&&<div className="flex items-center justify-between gap-3">
        <button type="button" className={buttonClass} disabled={currentPage===0} onClick={()=>{setPage(currentPage-1);setExpanded(null);}}>Precedente</button>
        <span className="text-xs font-bold text-slate-600">Pagina {currentPage+1} di {pages}</span>
        <button type="button" className={buttonClass} disabled={currentPage===pages-1} onClick={()=>{setPage(currentPage+1);setExpanded(null);}}>Successiva</button>
      </div>}
      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-black text-[#06142E]" aria-live="polite">{selectedEntries.length} selezionati per la valutazione</h3>
          <button type="button" className={buttonClass} disabled={selectedEntries.length===0} onClick={()=>{setDraft(null);setSelected([]);setPage(0);}}>Azzera</button>
        </div>
        {selectedEntries.length>0&&<div className="mt-2 flex flex-wrap gap-2">{selectedEntries.map(e=><span key={e.playerId} className="rounded-lg bg-slate-100 px-2 py-1 text-xs text-slate-700">{e.lastName} {e.firstName} ({appearanceLabel(e)})</span>)}</div>}
        {competitionId && <PlayerCleanupSelectionPreview key={JSON.stringify([competitionId,selectedEntries.map(e=>e.playerId)])} competitionId={competitionId} players={selectedEntries} onDemoArchive={onDemoArchive} autonomousProduction={autonomousDemo==="production"} onAutonomousPrepare={autonomousDemo?()=>setDraft({competitionId,players:selectedEntries.map(({playerId,firstName,lastName})=>({playerId,firstName,lastName}))}):undefined}/>}
        {!onDemoArchive && !autonomousDemo && <button type="button" disabled className="mt-3 w-full cursor-not-allowed rounded-xl bg-slate-200 px-4 py-3 text-xs font-black uppercase text-slate-600">Eliminazione diretta sospesa - usare manutenzione controllata</button>}
      </div>
      <p className="text-xs text-slate-600">Documenti letti: {current.documentsRead.toLocaleString("it-IT")}. L’audit non è uno snapshot atomico né certifica l’assenza di tutti i riferimenti; ogni candidato dovrà essere ricontrollato prima di una futura eliminazione.</p>
    </div>}
    {autonomousDemo&&competitionId&&((autonomousDemo==="async"||autonomousDemo==="production")?
      <PlayerCleanupAsyncPanel production={autonomousDemo==="production"} key={competitionId} competitionId={competitionId} draft={draft} onCommitted={()=>{active.current?.abort();active.current=null;setLoading(false);setReport(null);setSelected([]);setExpanded(null);setDraft(null);}}/>:
      <PlayerCleanupAutonomousPanel competitionId={competitionId} draft={draft} onCommitted={()=>{active.current?.abort();active.current=null;setLoading(false);setReport(null);setSelected([]);setExpanded(null);setDraft(null);}}/>)}
  </section>;
}
