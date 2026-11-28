"use client";

import { useState } from "react";
import {
  BEST_OF_MONTH_AWARD_LABELS,
  type BestOfMonthAwardKey,
  type GamesVotingPoll,
  type RankedVotingCandidate,
} from "@/src/types/GamesVoting";

type FinalizationInput = {
  awardKey: BestOfMonthAwardKey;
  resolvedPublicWinnerCandidateId?: string;
  refereeCandidateId: string;
  organizer1CandidateId: string;
  organizer2CandidateId: string;
};

type Selections = {
  resolvedPublicWinnerCandidateId: string;
  refereeCandidateId: string;
  organizer1CandidateId: string;
  organizer2CandidateId: string;
};

const KEYS: BestOfMonthAwardKey[] = [
  "player_of_the_month",
  "goal_of_the_month",
  "save_of_the_month",
];

const EMPTY: Selections = {
  resolvedPublicWinnerCandidateId: "",
  refereeCandidateId: "",
  organizer1CandidateId: "",
  organizer2CandidateId: "",
};

export default function BestOfMonthFinalizationPanel({
  poll,
  results,
  busy,
  onFinalize,
}: {
  poll: GamesVotingPoll;
  results: Partial<Record<BestOfMonthAwardKey, RankedVotingCandidate[]>> | undefined;
  busy: boolean;
  onFinalize: (input: FinalizationInput) => void;
}) {
  const [drafts, setDrafts] = useState<Partial<Record<BestOfMonthAwardKey, Selections>>>({});
  if (poll.type !== "best_of_the_month" || !poll.bestOfMonth) return null;

  const closed = poll.status === "closed";
  const update = (key: BestOfMonthAwardKey, field: keyof Selections, value: string) => {
    setDrafts((current) => ({
      ...current,
      [key]: { ...(current[key] ?? EMPTY), [field]: value },
    }));
  };

  return (
    <section className="mt-6 rounded-[22px] border border-[#06142E]/10 bg-white p-5 shadow-[0_12px_30px_rgba(6,20,46,0.07)]">
      <h2 className="text-xl font-black uppercase text-[#06142E]">Finalizzazione premi mensili</h2>
      <p className="mt-2 text-xs font-semibold leading-5 text-[#06142E]/55">
        Per ogni premio conta 1 punto il vincitore del voto pubblico, 1 il voto dell’arbitro e 1 ciascuno i due organizzatori.
        In caso di parità finale prevale il voto pubblico. L’operazione registra anche il premio nel profilo del vincitore.
      </p>
      {!closed ? (
        <p className="mt-3 rounded-[12px] bg-amber-50 p-3 text-xs font-bold text-amber-800">
          Per finalizzare devi prima chiudere la votazione con il comando «Chiudi votazione». Nessun premio può essere assegnato mentre il sondaggio è aperto.
        </p>
      ) : null}
      <div className="mt-5 space-y-5">
        {KEYS.map((key) => {
          const award = poll.bestOfMonth?.awards[key];
          const candidates = award?.candidates ?? [];
          const ranked = results?.[key] ?? [];
          const highest = Math.max(0, ...ranked.map((entry) => entry.votes));
          const tied = highest > 0 ? ranked.filter((entry) => entry.votes === highest) : [];
          const publicTie = tied.length > 1;
          const decision = poll.bestOfMonthDecisions?.[key];
          const finalWinner = candidates.find((candidate) => candidate.id === decision?.winnerCandidateId);
          const draft = drafts[key] ?? EMPTY;
          const ready = closed && highest > 0 && candidates.length >= 2 &&
            Boolean(draft.refereeCandidateId && draft.organizer1CandidateId && draft.organizer2CandidateId) &&
            (!publicTie || tied.some((candidate) => candidate.id === draft.resolvedPublicWinnerCandidateId));
          return (
            <div key={key} className="rounded-[16px] bg-[#F5F5F2] p-4">
              <h3 className="text-sm font-black uppercase text-[#06142E]">{BEST_OF_MONTH_AWARD_LABELS[key]}</h3>
              {decision?.status === "finalized" ? (
                <div className="mt-3 rounded-[12px] bg-emerald-50 p-3">
                  <p className="text-xs font-black text-emerald-800">Premio già finalizzato</p>
                  <p className="mt-1 text-sm font-bold text-[#06142E]">{finalWinner?.label ?? decision.winnerPlayerId}</p>
                  <p className="mt-1 text-[10px] text-[#06142E]/55">Finalizzazione salvata: per correggerla occorre una procedura di revisione controllata.</p>
                </div>
              ) : (
                <div className="mt-3 space-y-3">
                  <p className="text-xs font-semibold text-[#06142E]/65">
                    Voto pubblico: {highest === 0 ? "nessun voto ricevuto" : publicTie
                      ? `parità tra ${tied.length} candidati (${highest} voti)`
                      : `${tied[0]?.label ?? "—"} (${highest} voti)`}
                  </p>
                  {publicTie ? (
                    <SelectCandidate
                      label="Risolvi parità voto pubblico"
                      value={draft.resolvedPublicWinnerCandidateId}
                      candidates={tied}
                      disabled={busy || !closed}
                      onChange={(value) => update(key, "resolvedPublicWinnerCandidateId", value)}
                    />
                  ) : null}
                  {(["refereeCandidateId", "organizer1CandidateId", "organizer2CandidateId"] as const).map((field, index) => (
                    <SelectCandidate
                      key={field}
                      label={["Voto arbitro", "Voto organizzatore 1", "Voto organizzatore 2"][index]}
                      value={draft[field]}
                      candidates={candidates}
                      disabled={busy || !closed}
                      onChange={(value) => update(key, field, value)}
                    />
                  ))}
                  <button
                    type="button"
                    disabled={busy || !ready}
                    onClick={() => onFinalize({
                      awardKey: key,
                      ...(publicTie ? { resolvedPublicWinnerCandidateId: draft.resolvedPublicWinnerCandidateId } : {}),
                      refereeCandidateId: draft.refereeCandidateId,
                      organizer1CandidateId: draft.organizer1CandidateId,
                      organizer2CandidateId: draft.organizer2CandidateId,
                    })}
                    className="min-h-11 w-full rounded-[12px] bg-[#06142E] px-4 text-xs font-black uppercase text-white disabled:opacity-35"
                  >
                    Finalizza {BEST_OF_MONTH_AWARD_LABELS[key]}
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function SelectCandidate({
  label,
  value,
  candidates,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  candidates: Array<{ id: string; label: string }>;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <label className="block">
      <span className="text-[10px] font-black uppercase tracking-[0.08em] text-[#06142E]/60">{label}</span>
      <select
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        className="mt-1 min-h-11 w-full rounded-[12px] border border-[#06142E]/10 bg-white px-3 text-xs font-bold text-[#06142E] disabled:opacity-50"
      >
        <option value="">Seleziona un candidato</option>
        {candidates.map((candidate) => (
          <option key={candidate.id} value={candidate.id}>{candidate.label}</option>
        ))}
      </select>
    </label>
  );
}
