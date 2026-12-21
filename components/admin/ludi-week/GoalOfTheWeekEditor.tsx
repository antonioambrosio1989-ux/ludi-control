"use client";

import { useState } from "react";
import { auth } from "@/src/lib/firebase";
import type { GoalOfTheWeekSelection } from "@/src/types/MatchweekAwardsPublication";
import type { LudiWeekDateRange } from "@/src/services/calendar/LudiWeekDateRange";
import { sameGoalOfTheWeek } from "@/src/services/matchweek/GoalOfTheWeek";

type Option = { id: string; label: string; players: { id: string; label: string }[] };
export default function GoalOfTheWeekEditor({ seasonId, matchweek, initial, options, onSaved, disabled = false, reviewedAwardDateRange, reviewedAwardMatchIds, onBusyChange }: {
  seasonId: string; matchweek: number; initial: GoalOfTheWeekSelection | null; options: Option[]; onSaved: (selection: GoalOfTheWeekSelection | null) => void | Promise<void>;
  disabled?: boolean; reviewedAwardDateRange?: LudiWeekDateRange; reviewedAwardMatchIds?: string[]; onBusyChange?: (busy: boolean) => void;
}) {
  const [saved, setSaved] = useState(initial);
  const [matchId, setMatchId] = useState(initial?.matchId ?? "");
  const [playerId, setPlayerId] = useState(initial?.playerId ?? "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const match = options.find(row => row.id === matchId);
  const selection = match?.players.some(row => row.id === playerId) ? { matchId, playerId } : null;
  async function save(next: GoalOfTheWeekSelection | null) {
    if (busy || disabled) return;
    setBusy(true); onBusyChange?.(true); setMessage("");
    try {
      const user = auth.currentUser;
      if (!user) throw new Error("Accedi nuovamente come amministratore.");
      const response = await fetch("/api/admin/matchweek-awards", {
        method: "PATCH", cache: "no-store", headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` },
        body: JSON.stringify({ seasonId, matchweek, selection: next, expected: saved, reviewedAwardDateRange, reviewedAwardMatchIds }),
      });
      const result = await response.json() as { ok?: boolean; error?: string };
      if (!response.ok || !result.ok) throw new Error(result.error ?? "Salvataggio GOTW non riuscito.");
      await onSaved(next);
      setSaved(next); setMatchId(next?.matchId ?? ""); setPlayerId(next?.playerId ?? "");
      setMessage(next ? "GOTW salvato." : "GOTW revocato.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Salvataggio non riuscito."); }
    finally { setBusy(false); onBusyChange?.(false); }
  }
  const field = "mt-1 w-full rounded-xl border border-[#06142E]/15 bg-white p-3 text-sm font-bold text-[#06142E]";
  return <section className="space-y-3 rounded-[22px] bg-white p-5 shadow-[0_10px_24px_rgba(6,20,46,0.08)]">
    <h2 className="text-xl font-black text-[#06142E]">⚽ Goal of the Week</h2>
    <p className="text-xs font-bold text-[#06142E]/50">Assegna il riconoscimento a un marcatore delle partite selezionate. Il video resta indipendente su Instagram.</p>
    <label className="block text-xs font-black text-[#06142E]">Partita
      <select className={field} disabled={busy || disabled} value={matchId} onChange={event => { setMatchId(event.target.value); setPlayerId(""); }}>
        <option value="">Seleziona partita</option>
        {options.map(row => <option key={row.id} value={row.id}>{row.label}</option>)}
      </select>
    </label>
    <label className="block text-xs font-black text-[#06142E]">Marcatore
      <select className={field} disabled={busy || disabled || !match} value={playerId} onChange={event => setPlayerId(event.target.value)}>
        <option value="">Seleziona marcatore</option>
        {match?.players.map(row => <option key={row.id} value={row.id}>{row.label}</option>)}
      </select>
    </label>
    {saved && <p className="text-xs font-bold text-[#06142E]">GOTW assegnato: {options.find(row => row.id === saved.matchId)?.players.find(row => row.id === saved.playerId)?.label ?? saved.playerId}</p>}
    <div className="flex flex-wrap gap-2">
      <button type="button" className="rounded-xl bg-[#06142E] px-4 py-3 text-xs font-black uppercase text-white disabled:opacity-40" disabled={busy || disabled || !selection || sameGoalOfTheWeek(saved, selection)} onClick={() => void save(selection)}>Salva GOTW</button>
      {saved && <button type="button" className="rounded-xl border border-[#06142E]/20 px-4 py-3 text-xs font-black uppercase disabled:opacity-40" disabled={busy || disabled} onClick={() => { if (window.confirm("Revocare il Goal of the Week?")) void save(null); }}>Revoca GOTW</button>}
    </div>
    {message && <p role="status" className="text-sm font-bold text-[#06142E]">{message}</p>}
  </section>;
}
