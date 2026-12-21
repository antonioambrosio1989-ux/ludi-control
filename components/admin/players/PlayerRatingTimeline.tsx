"use client";

import { useEffect, useState } from "react";
import { auth } from "@/src/lib/firebase";
import type { RatingTimeline } from "@/src/services/rating/LudiRatingTimeline";

const signed = (n: number) => n > 0 ? "+" + n.toLocaleString("it-IT") : n.toLocaleString("it-IT");
const color = (trend: string) => trend === "rising" ? "text-emerald-700" : trend === "falling" ? "text-red-600" : "text-slate-600";

export default function PlayerRatingTimeline({ seasonId, playerId }: { seasonId: string; playerId: string }) {
  const [timeline, setTimeline] = useState<RatingTimeline | null>(null);
  const [error, setError] = useState("");
  const [notRegistered, setNotRegistered] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const token = await auth.currentUser?.getIdToken();
        if (!token) throw new Error("Accesso richiesto");
        const query = new URLSearchParams({ seasonId, playerId });
        const response = await fetch("/api/admin/player-rating-history?" + query, {
          headers: { Authorization: "Bearer " + token }, cache: "no-store", signal: controller.signal,
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Storico non disponibile");
        if (controller.signal.aborted) return;
        setTimeline(data.timeline ?? null);
        setNotRegistered(data.notRegistered === true);
        setError("");
      } catch (e) {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "Storico non disponibile");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [seasonId, playerId, refresh]);

  return (
    <section className="mt-4 min-w-0 max-w-full rounded-2xl border border-slate-200 bg-white p-4 text-[#06142E]" aria-label="Andamento rating">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-black uppercase">Andamento rating</h3>
        <button type="button" disabled={loading} onClick={() => {setLoading(true); setRefresh(n => n+1);}}
          className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-bold disabled:opacity-50">Aggiorna</button>
      </div>
      <p className="mt-1 text-xs text-slate-500">Anteprima nuova scala · Stagione 2026/27 · Dati salvati</p>
      {loading && <p className="mt-3 text-xs" role="status">Caricamento storico rating…</p>}
      {error && <p className="mt-3 text-sm text-red-600" role="alert">{error}</p>}
      {!loading && !error && notRegistered && <p className="mt-3 text-sm text-slate-500">Nessuna iscrizione nella stagione selezionata.</p>}
      {!loading && !error && timeline && <>
        <div className="mt-3 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-xs font-bold">
          <span>Iniziale <strong className="text-base">{timeline.initial ?? "NP"}</strong></span>
          <span>Attuale <strong className="text-base">{timeline.current ?? "NP"}</strong></span>
          {timeline.variation !== undefined && <span className={color(timeline.variation > 0 ? "rising" : timeline.variation < 0 ? "falling" : "stable")}>{signed(timeline.variation)}</span>}
          {timeline.potwBonus > 0 && <span>POTW +{timeline.potwBonus}</span>}
        </div>
        {timeline.cells.length ? <div className="mt-3 w-full max-w-full overflow-x-auto pb-2" tabIndex={0} role="region" aria-label="Partite in ordine cronologico">
          <div className="flex w-max">
            {timeline.cells.map(cell => (
              <div key={cell.phase + "|" + cell.matchId} className="min-w-[58px] shrink-0 border-r border-slate-200 px-2 text-center last:border-0"
                title={cell.label + " · " + (cell.vote === undefined ? "SV" : "Voto " + cell.vote.toLocaleString("it-IT")) + " · " + signed(cell.voteDelta) + (cell.potwBonus ? " · POTW +" + cell.potwBonus : "")}>
                <div className="text-xs font-bold">{cell.number}</div>
                <div className="whitespace-nowrap text-[10px] text-slate-500">{cell.date.slice(8,10)}/{cell.date.slice(5,7)}</div>
                <div className={"mt-1 text-lg font-black tabular-nums " + color(cell.trend)}>{cell.rating ?? "NP"}</div>
              </div>
            ))}
          </div>
        </div> : <p className="mt-3 text-xs text-slate-500">Nessuna partita disputata con tabellino pubblicato.</p>}
        {timeline.potwBonus > timeline.unattachedBonus && <p className="mt-1 text-xs text-slate-500">Bonus POTW attribuito all’ultima partita utile del periodo premiato.</p>}
        {timeline.unattachedBonus > 0 && <p className="mt-1 text-xs text-amber-700">Bonus POTW +{timeline.unattachedBonus} incluso nel totale ma non attribuibile a una singola partita.</p>}
      </>}
    </section>
  );
}
