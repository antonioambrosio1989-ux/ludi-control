"use client";

import Image from "next/image";
import { useEffect, useMemo, useState } from "react";
import { ChevronDown, Plus, Trash2, Upload } from "lucide-react";
import { MONTHLY_SUGGESTION_LIMIT, type MonthlySuggestion } from "@/src/services/games/voting/BestOfMonthMonthlySelection";
import { useFirebaseIdToken } from "@/src/hooks/useFirebaseIdToken";
import { useUploadThing } from "@/src/utils/uploadthing";
import {
  BEST_OF_MONTH_AWARD_LABELS,
  type BestOfMonthAwardKey,
  type VotingCandidate,
} from "@/src/types/GamesVoting";

const AWARDS: BestOfMonthAwardKey[] = [
  "player_of_the_month", "goal_of_the_month", "save_of_the_month",
];

async function checkFourByFive(file: File, kind: "image" | "video") {
  const url = URL.createObjectURL(file);
  try {
    const dimensions = await new Promise<{ width: number; height: number }>((resolve, reject) => {
      if (kind === "image") {
        const image = new window.Image();
        image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
        image.onerror = () => reject(new Error("Impossibile leggere l'immagine."));
        image.src = url;
      } else {
        const video = document.createElement("video");
        video.preload = "metadata";
        video.onloadedmetadata = () => resolve({ width: video.videoWidth, height: video.videoHeight });
        video.onerror = () => reject(new Error("Impossibile leggere il video."));
        video.src = url;
      }
    });
    if (!dimensions.height || Math.abs(dimensions.width / dimensions.height - 4 / 5) > 0.02) {
      throw new Error("Il file deve essere verticale con rapporto 4:5 (ad esempio 1080 × 1350). ");
    }
  } finally {
    URL.revokeObjectURL(url);
  }
}

export default function BestOfMonthCandidateBuilder({
  awards, options, disabled, identityLocked = false, onChange, gameId, pollId, monthKey, onUploading,
}: {
  awards: Record<BestOfMonthAwardKey, VotingCandidate[]>;
  options: VotingCandidate[];
  disabled: boolean;
  identityLocked?: boolean;
  onUploading?: (busy: boolean) => void;
  onChange: (value: Record<BestOfMonthAwardKey, VotingCandidate[]>) => void;
  gameId: string;
  pollId: string;
  monthKey: string;
}) {
  const { idToken } = useFirebaseIdToken();
  const [uploading, setUploading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const headers = (): Record<string, string> => idToken ? { Authorization: `Bearer ${idToken}` } : {};
  const photoUpload = useUploadThing("bestOfTheMonthImageUploader", { headers });
  const videoUpload = useUploadThing("bestOfTheMonthVideoUploader", { headers });

  const [expanded, setExpanded] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<MonthlySuggestion[]>([]);
  const [suggestionsMonth, setSuggestionsMonth] = useState("");
  const [suggestionsLoading, setSuggestionsLoading] = useState(false);
  const [suggestionsError, setSuggestionsError] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (identityLocked || !/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey) || !idToken) return;
    const controller = new AbortController();
    let active = true;
    const load = async () => {
      setSuggestionsLoading(true);
      setSuggestionsError(null);
      setSuggestions([]);
      setExpanded(null);
      try {
        const query = new URLSearchParams({ monthSuggestions: "1", pollId, monthKey });
        const response = await fetch(
          `/api/admin/games/votazioni/${encodeURIComponent(gameId)}?${query}`,
          { headers: { Authorization: `Bearer ${idToken}` }, signal: controller.signal },
        );
        const data = await response.json() as { suggestions?: MonthlySuggestion[]; error?: string };
        if (!response.ok) throw new Error(data.error || "Calcolo suggerimenti non riuscito.");
        if (active) { setSuggestions(data.suggestions ?? []); setSuggestionsMonth(monthKey); }
      } catch (reason) {
        if (active) setSuggestionsError(reason instanceof Error ? reason.message : "Errore nel calcolo.");
      } finally {
        if (active) setSuggestionsLoading(false);
      }
    };
    void load();
    return () => { active = false; controller.abort(); };
  }, [gameId, pollId, monthKey, idToken, refresh, identityLocked]);

  function addMonthlySuggestion(suggestion: MonthlySuggestion) {
    const existing = awards.player_of_the_month.some(candidate => candidate.playerId === suggestion.playerId || candidate.id === suggestion.playerId);
    if (existing || disabled || identityLocked) return;
    setCandidates("player_of_the_month", [
      ...awards.player_of_the_month,
      { id: suggestion.playerId, playerId: suggestion.playerId, label: suggestion.label,
        teamId: suggestion.teamId, teamName: suggestion.teamName },
    ]);
  }

  const teams = useMemo(() => {
    const map = new Map<string, string>();
    for (const player of options) if (player.teamId) map.set(player.teamId, player.teamName || player.teamId);
    return [...map.entries()].sort((a,b) => a[1].localeCompare(b[1], "it"));
  }, [options]);

  function setCandidates(key: BestOfMonthAwardKey, next: VotingCandidate[]) {
    onChange({ ...awards, [key]: next });
  }

  function replaceCandidate(key: BestOfMonthAwardKey, index: number, patch: Partial<VotingCandidate>) {
    setCandidates(key, awards[key].map((candidate, i) => i === index ? { ...candidate, ...patch } : candidate));
  }

  async function uploadMedia(key: BestOfMonthAwardKey, index: number, file: File, mediaRole: "primary" | "cover" = "primary") {
    const kind = key === "player_of_the_month" || mediaRole === "cover" ? "image" : "video";
    if (disabled || uploading) return;
    if (!idToken) { setError("Sessione Admin non disponibile. Ricarica la pagina."); return; }
    if (!file.type.startsWith(kind + "/")) { setError(`Seleziona un file ${kind === "image" ? "immagine" : "video"}.`); return; }
    const uploadKey = `${key}-${index}-${mediaRole}`;
    setUploading(uploadKey); onUploading?.(true);
    setError(null);
    try {
      await checkFourByFive(file, kind);
      const files = kind === "image" ? await photoUpload.startUpload([file]) : await videoUpload.startUpload([file]);
      const uploaded = files?.[0];
      const url = uploaded?.ufsUrl ?? uploaded?.url;
      if (!url) throw new Error("Caricamento non riuscito.");
      if (kind === "image") replaceCandidate(key, index, mediaRole === "cover" && key === "player_of_the_month" ? { coverUrl: url } : { imageUrl: url });
      else replaceCandidate(key, index, { videoUrl: url });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Errore durante l'upload.");
    } finally { setUploading(null); onUploading?.(false); }
  }

  return (
    <div className="mt-5 space-y-5">
      {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-xs font-bold text-red-700">{error}</p>}
      {!identityLocked && <section className="rounded-[18px] border border-[#06142E]/10 bg-white p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-black uppercase text-[#06142E]">I {MONTHLY_SUGGESTION_LIMIT} migliori del mese</h3>
            <p className="mt-1 text-xs text-[#06142E]/60">Media voto dei tabellini pubblicati · Minimo 50% di presenze. Matchweek intere al mese con più gare; recuperi per data effettiva.</p>
          </div>
          <button type="button" className="rounded-lg border border-[#06142E]/20 px-3 py-2 text-[10px] font-black uppercase text-[#06142E]" disabled={suggestionsLoading || !monthKey} onClick={() => setRefresh(value => value + 1)}>Aggiorna</button>
        </div>
        {!monthKey ? <p className="mt-3 text-xs text-[#06142E]/50">Seleziona prima il mese.</p> : null}
        {suggestionsLoading ? <p className="mt-3 text-xs text-[#06142E]/50">Calcolo della classifica mensile...</p> : null}
        {suggestionsError ? <p role="alert" className="mt-3 text-xs font-bold text-red-700">{suggestionsError}</p> : null}
        {!suggestionsLoading && !suggestionsError && monthKey && (suggestionsMonth === monthKey && suggestions.length === 0) ? <p className="mt-3 text-xs text-[#06142E]/50">Nessun giocatore con presenze e voti sufficienti per questo mese.</p> : null}
        <div className="mt-3 space-y-2">
          {(suggestionsMonth === monthKey ? suggestions : []).map((suggestion, index) => {
            const selected = awards.player_of_the_month.some(candidate => candidate.playerId === suggestion.playerId || candidate.id === suggestion.playerId);
            return (
              <div key={`${suggestion.teamId}-${suggestion.playerId}`} className="min-w-0 rounded-xl bg-[#F5F5F2] px-3 py-2">
                <div className="flex items-center gap-2">
                  <span className="w-5 shrink-0 text-xs font-black text-[#06142E]/50">{index + 1}°</span>
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-xs font-black text-[#06142E]">{suggestion.label}</p>
                    <p className="text-[10px] text-[#06142E]/55">{suggestion.teamName} · {suggestion.appearances}/{suggestion.teamMatches} presenze · {suggestion.ratedMatches} voti</p>
                  </div>
                  <span className="text-sm font-black tabular-nums text-[#06142E]">{suggestion.averageVote.toFixed(2).replace(".", ",")}</span>
                  <button type="button" className="shrink-0 rounded-lg bg-[#06142E] px-2 py-2 text-[10px] font-bold text-white disabled:opacity-40" disabled={selected || disabled} onClick={() => addMonthlySuggestion(suggestion)}>{selected ? "Presente" : "Aggiungi"}</button>
                </div>
                <button type="button" aria-expanded={expanded === suggestion.playerId} className="mt-2 flex items-center gap-1 rounded-lg border border-[#06142E]/15 px-2 py-1.5 text-[10px] font-black text-[#06142E]" onClick={() => setExpanded(current => current === suggestion.playerId ? null : suggestion.playerId)}>
                  <ChevronDown size={14} className={expanded === suggestion.playerId ? "rotate-180" : ""}/> {expanded === suggestion.playerId ? "Chiudi prestazioni" : "Ispeziona prestazioni"}
                </button>
                {expanded === suggestion.playerId && (
                  <div className="mt-2 min-w-0 rounded-lg bg-white p-2 text-[#06142E]">
                    <div className="flex flex-wrap gap-x-3 gap-y-1 px-1 pb-2 text-[10px] font-bold">
                      <span>{suggestion.appearances} presenze</span>
                      <span>{suggestion.performances.filter(p => p.isMvp).length} MOTM</span>
                      <span>{suggestion.performances.reduce((sum,p) => sum+p.goals,0)} gol</span>
                      <span>{suggestion.performances.reduce((sum,p) => sum+p.assists,0)} assist</span>
                      <span>{suggestion.performances.filter(p => p.cleanSheet).length} CS</span>
                    </div>
                    <div className="max-w-full overflow-x-auto">
                      <table className="w-full min-w-[280px] text-left text-[10px]">
                        <thead className="border-b border-[#06142E]/10 text-[#06142E]/60">
                          <tr><th className="p-1"># / Data</th><th className="p-1">Avversario</th><th className="p-1 text-center">Voto</th><th className="p-1 text-center">MOTM</th><th className="p-1 text-right">G / A / CS</th></tr>
                        </thead>
                        <tbody>
                          {suggestion.performances.map((p,i) => (
                            <tr key={p.matchId} className="border-b border-[#06142E]/10 last:border-b-0">
                              <td className="whitespace-nowrap p-1 font-bold">{i+1}<span className="block font-normal text-[#06142E]/55">{p.date.slice(8,10)}/{p.date.slice(5,7)}</span></td>
                              <td className="break-words p-1 font-bold">{p.opponent}{p.attribution !== "matchweek" && <span className="block text-[9px] font-normal text-[#06142E]/60">{p.attribution === "recovery" ? "Recupero / spostata" : p.attribution === "inferredRecovery" ? "Recupero dedotto" : "Data effettiva"}</span>}</td>
                              <td className="p-1 text-center font-black tabular-nums">{p.vote === null ? "SV" : p.vote.toFixed(1).replace(".", ",")}</td>
                              <td className="p-1 text-center font-bold text-emerald-700">{p.isMvp ? "Sì" : "—"}</td>
                              <td className="whitespace-nowrap p-1 text-right tabular-nums">{p.goals} / {p.assists} / {p.cleanSheet ? 1 : 0}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <p className="mt-2 text-[9px] text-[#06142E]/55">G = gol · A = assist · CS = clean sheet · MOTM da tabellino.</p>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <p className="mt-3 text-[10px] text-[#06142E]/50">I suggerimenti non modificano le nomination finché non premi Aggiungi. La foto 4:5 andrà caricata nel candidato.</p>
      </section>}

      {AWARDS.map((key) => {
        const kind = key === "player_of_the_month" ? "image" : "video";
        return (
          <div key={key} className="rounded-[18px] bg-[#F5F5F2] p-4">
            <h3 className="font-black uppercase text-[#06142E]">{BEST_OF_MONTH_AWARD_LABELS[key]}</h3>
            <p className="mt-1 text-xs font-bold text-[#06142E]/50">{kind === "image" ? "Foto" : "Video e copertina"} in formato verticale 4:5.</p>
            <div className="mt-4 space-y-3">
              {awards[key].map((candidate, index) => {
                const teamPlayers = options.filter((player) => player.teamId === candidate.teamId);
                const mediaUrl = kind === "image" ? candidate.imageUrl : candidate.videoUrl;
                const busy = uploading === `${key}-${index}-primary`;
                const coverUrl = kind === "image" ? candidate.coverUrl : candidate.imageUrl;
                const coverBusy = uploading === `${key}-${index}-cover`;
                return (
                  <div key={`${key}-${index}`} className="rounded-[14px] border border-[#06142E]/10 bg-white p-3">
                    <div className="mb-3 flex items-center justify-between">
                      <p className="text-[10px] font-black uppercase text-[#06142E]/40">Candidato {index + 1}</p>
                      <button type="button" aria-label="Rimuovi candidato" disabled={disabled || identityLocked || Boolean(uploading)} onClick={() => setCandidates(key, awards[key].filter((_, i) => i !== index))} className="rounded-lg bg-red-50 p-2 text-red-700 disabled:opacity-40"><Trash2 size={16}/></button>
                    </div>
                    <label className="block text-xs font-bold text-[#06142E]">1. Squadra
                      <select className="admin-input mt-2" disabled={disabled || identityLocked || Boolean(uploading)} value={candidate.teamId ?? ""} onChange={(event) => {
                        const teamId = event.target.value;
                        const teamName = teams.find(([id]) => id === teamId)?.[1] ?? "";
                        setCandidates(key, awards[key].map((current, i) => i === index ? { id: `draft-${key}-${index}`, label: "", teamId, teamName } : current));
                      }}>
                        <option value="">Seleziona la squadra</option>
                        {teams.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                      </select>
                    </label>
                    <label className="mt-3 block text-xs font-bold text-[#06142E]">2. Giocatore
                      <select className="admin-input mt-2" disabled={disabled || identityLocked || Boolean(uploading) || !candidate.teamId} value={candidate.playerId ?? ""} onChange={(event) => {
                        const player = teamPlayers.find((item) => item.playerId === event.target.value);
                        if (!player) return;
                        if (awards[key].some((other, i) => i !== index && other.playerId === player.playerId)) { setError("Questo giocatore è già candidato per il premio."); return; }
                        setCandidates(key, awards[key].map((current, i) => i === index ? {
                          id: player.playerId || player.id, playerId: player.playerId || player.id,
                          label: player.label, teamId: player.teamId, teamName: player.teamName,
                        } : current));
                        setError(null);
                      }}>
                        <option value="">Seleziona il giocatore</option>
                        {teamPlayers.map((player) => <option key={player.id} value={player.playerId || player.id}>{player.label}</option>)}
                      </select>
                    </label>
                    <div className="mt-3">
                      <p className="text-xs font-bold text-[#06142E]">3. {kind === "image" ? "Foto" : "Video"} 4:5</p>
                      <label className={`mt-2 flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#06142E] px-3 text-xs font-black text-white ${disabled || Boolean(uploading) || !candidate.playerId ? "pointer-events-none opacity-40" : ""}`}>
                        <Upload size={15}/>{busy ? "Caricamento..." : mediaUrl ? "Sostituisci file" : `Carica ${kind === "image" ? "foto" : "video"}`}
                        <input type="file" accept={kind === "image" ? "image/*" : "video/*"} className="sr-only" disabled={disabled || Boolean(uploading) || !candidate.playerId} onChange={(event) => {const file=event.target.files?.[0]; if(file) void uploadMedia(key,index,file);event.currentTarget.value="";}}/>
                      </label>
                      {mediaUrl && (kind === "image" ? <Image unoptimized width={192} height={240} src={mediaUrl} alt={`Foto ${candidate.label}`} className="mt-3 aspect-[4/5] max-h-60 rounded-xl object-cover"/> : <video src={mediaUrl} controls playsInline preload="metadata" className="mt-3 aspect-[4/5] max-h-72 rounded-xl object-contain"/>)}
                      {(
                        <div className="mt-4 border-t border-[#06142E]/10 pt-4">
                          <p className="text-xs font-bold text-[#06142E]">4. Copertina 4:5 (solo anteprima)</p>
                          <label className={`mt-2 flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#06142E] px-3 text-xs font-black text-white ${disabled || Boolean(uploading) || !candidate.playerId ? "pointer-events-none opacity-40" : ""}`}>
                            <Upload size={15}/>{coverBusy ? "Caricamento copertina..." : coverUrl ? "Sostituisci copertina" : "Carica copertina"}
                            <input type="file" accept="image/*" className="sr-only" disabled={disabled || Boolean(uploading) || !candidate.playerId} onChange={(event) => {const file=event.target.files?.[0]; if(file) void uploadMedia(key,index,file,"cover");event.currentTarget.value="";}}/>
                          </label>
                          {coverUrl ? <Image unoptimized width={192} height={240} src={coverUrl} alt={`Copertina ${candidate.label}`} className="mt-3 aspect-[4/5] max-h-60 rounded-xl object-cover"/> : <p className="mt-2 text-xs text-[#06142E]/45">Nessuna copertina caricata.</p>}
                          {coverUrl && <button type="button" disabled={disabled || Boolean(uploading)} onClick={()=>replaceCandidate(key,index,kind==="image"?{coverUrl:undefined}:{imageUrl:undefined})} className="mt-2 text-xs font-bold text-red-700">Rimuovi copertina</button>}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
              <button type="button" disabled={disabled || identityLocked || Boolean(uploading)} onClick={() => setCandidates(key, [...awards[key], { id: `draft-${key}-${Date.now()}`, label: "" }])} className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#06142E]/10 text-xs font-black uppercase text-[#06142E] disabled:opacity-40"><Plus size={16}/> Aggiungi candidato</button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
