"use client";

import { useState, useRef } from "react";
import { auth } from "@/src/lib/firebase";
import type { inspectPlayerMergeOperations } from "@/src/services/player/PlayerMergeOperations";

type History = Awaited<ReturnType<typeof inspectPlayerMergeOperations>>;
type Audit = History["history"][number];
type Preview = { auditId: string; restoreDigest: string; documentsAffected: number; targetPlayerId: string; sourcePlayerId: string };
async function call<T>(input: Record<string, unknown>): Promise<T> {
  const user = auth.currentUser;
  if (!user) throw new Error("Sessione scaduta: accedi nuovamente.");
  const response = await fetch("/api/admin/player-merge", {
    method: "POST", cache: "no-store", headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` },
    body: JSON.stringify(input),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "Operazione non riuscita.");
  return data as T;
}
const date = (value: string | null) => value ? new Date(value).toLocaleString("it-IT", { timeZone: "Europe/Rome" }) : "—";
const button = "rounded-lg bg-[#06142E] px-3 py-2 text-sm font-bold text-white disabled:opacity-40";

export default function AdminPlayerMergeOperationsPanel({ mergeBusy, onBusyChange }: { mergeBusy: boolean; onBusyChange: (busy: boolean) => void }) {
  const [history, setHistory] = useState<History | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [selected, setSelected] = useState<Audit | null>(null);
  const [confirm, setConfirm] = useState("");
  const [recovery, setRecovery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [reloadRequired, setReloadRequired] = useState(false);
  const inFlight = useRef(false);
  const disabled = busy || mergeBusy || reloadRequired;
  async function run(work: () => Promise<void>) {
    if (inFlight.current || mergeBusy || reloadRequired) return;
    inFlight.current = true; setBusy(true); onBusyChange(true); setError(""); setMessage("");
    try { await work(); }
    catch (e) { setError(e instanceof Error ? e.message : "Operazione non riuscita."); setPreview(null); setConfirm(""); setRecovery(""); }
    finally { inFlight.current = false; setBusy(false); onBusyChange(false); }
  }
  async function refresh() {
    setPreview(null); setSelected(null); setConfirm(""); setRecovery(""); setHistory(null);
    setHistory(await call<History>({ action: "history" }));
  }
  function analyze(audit: Audit) {
    return run(async () => {
      setPreview(null); setSelected(audit); setConfirm(""); setRecovery("");
      const result = await call<Preview>({ action: "restore-preview", auditId: audit.auditId });
      if (result.auditId !== audit.auditId || result.sourcePlayerId !== audit.sourcePlayerId || result.targetPlayerId !== audit.targetPlayerId) throw new Error("Anteprima incoerente. Aggiornare lo storico.");
      setPreview(result);
    });
  }
  function apply() {
    if (!preview || confirm !== "RIPRISTINA") return;
    return run(async () => {
      const result = await call<{restored: boolean}>({ action: "restore-apply", auditId: preview.auditId, restoreDigest: preview.restoreDigest, confirmation: confirm });
      if (!result.restored) throw new Error("Ripristino non confermato dal server.");
      setPreview(null); setConfirm(""); setHistory(null); setReloadRequired(true);
      setMessage("Ripristino completato. Ricaricamento dei profili.");
      window.location.reload();
    });
  }
  function recover() {
    if (!history?.recoveryDigest || recovery !== "OPERAZIONE TERMINATA") return;
    return run(async () => {
      const result = await call<{recovered: boolean}>({ action: "recover-merge-lock", recoveryDigest: history.recoveryDigest, confirmation: recovery });
      if (!result.recovered) throw new Error("Recupero non confermato dal server.");
      setHistory(null); setRecovery(""); setPreview(null); setConfirm("");
      setMessage("Blocco revocato e registrato. Aggiornare lo stato prima di proseguire.");
    });
  }
  return (
    <section className="mb-5 space-y-4 rounded-[18px] bg-white p-5 text-[#06142E] shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-black uppercase">Storico unioni e blocchi</h2>
        <button type="button" className={button} disabled={disabled} onClick={() => void run(refresh)}>{busy ? "Verifica in corso…" : "Aggiorna stato"}</button>
      </div>
      <p className="text-sm text-slate-600">Registro globale delle competizioni. Il ripristino è disponibile esclusivamente nell’ambiente demo certificato dal server.</p>
      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {message && <p role="status" className="rounded-lg bg-green-50 p-3 text-sm text-green-900">{message}</p>}
      {reloadRequired && <button type="button" className={button} onClick={() => window.location.reload()}>Ricarica pagina</button>}
      {history && <>
        <div className="space-y-2">
          <h3 className="font-bold">Blocchi operativi</h3>
          {history.locks.map(lock => <div key={lock.label} className="flex flex-wrap justify-between gap-2 rounded-lg border p-2 text-sm"><span>{lock.label}</span><span className={lock.active ? "font-bold text-amber-800" : "text-slate-500"}>{lock.active ? `Attivo / da verificare · ${lock.detail} ${lock.since ? date(lock.since) : ""}` : "Non rilevato"}</span></div>)}
          <p className="text-xs text-slate-600">Lo stato non certifica l’assenza di tutti i processi attivi. Archivio, WhatsApp, immagini, quiz e tabellini richiedono verifica tecnica; non sono sbloccabili da questa schermata.</p>
          {history.recoveryDigest && <div className="space-y-2 rounded-lg border border-amber-400 p-3 text-sm">
            <p className="font-bold">Recupero blocco Player Merge (solo demo)</p>
            <p>Solo dopo aver verificato che il processo è terminato. Il blocco ha almeno 15 minuti; il tempo trascorso non prova che sia abbandonato. Digitare OPERAZIONE TERMINATA.</p>
            <input aria-label="Conferma recupero blocco" value={recovery} onChange={e => setRecovery(e.target.value)} disabled={disabled} className="w-full rounded border p-2" />
            <button type="button" className={button} disabled={disabled || recovery !== "OPERAZIONE TERMINATA"} onClick={() => void recover()}>Revoca blocco verificato</button>
          </div>}
        </div>
        <h3 className="font-bold">Ultime 50 unioni</h3>
        {history.historyTruncated && <p className="text-xs text-slate-600">Sono presenti altre unioni non mostrate.</p>}
        {!history.history.length && <p className="text-sm text-slate-500">Nessuna unione registrata con data.</p>}
        {history.history.map(audit => <div key={audit.auditId} className="space-y-2 rounded-lg border p-3 text-sm">
          <p className="font-bold break-words">{audit.sourcePlayerName || audit.sourcePlayerId} → {audit.targetPlayerName || audit.targetPlayerId}</p>
          <p className="text-xs break-all text-slate-600">{date(audit.at)} · {audit.documentsAffected} documenti · {audit.status === "restored" ? "Ripristinata" : audit.status || "Stato non certificato"} · {audit.version}</p>
          <p className="break-all text-xs text-slate-500">Audit: {audit.auditId}</p>
          {audit.restoredAt && <p>Ripristinata il {date(audit.restoredAt)}</p>}
          {audit.eligible && <button type="button" className={button} disabled={disabled} onClick={() => void analyze(audit)}>Analizza ripristino</button>}
          {preview && selected?.auditId === audit.auditId && <div className="space-y-2 rounded-lg border border-amber-400 p-3">
            <p className="font-bold">Anteprima: {preview.documentsAffected} documenti da ripristinare.</p>
            <p>Il profilo duplicato verrà ricreato. Il server ricontrollerà il backup e l’anteprima. Digitare RIPRISTINA per confermare.</p>
            <input aria-label="Conferma ripristino" className="w-full rounded border p-2" disabled={disabled} value={confirm} onChange={e => setConfirm(e.target.value)} />
            <div className="flex flex-wrap gap-2"><button type="button" className={button} disabled={disabled || confirm !== "RIPRISTINA"} onClick={() => void apply()}>Conferma ripristino</button><button type="button" disabled={disabled} className="rounded-lg border px-3 py-2" onClick={() => {setPreview(null); setConfirm("");}}>Annulla</button></div>
          </div>}
        </div>)}
      </>}
    </section>
  );
}
