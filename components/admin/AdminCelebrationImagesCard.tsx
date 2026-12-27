"use client";
import { useEffect, useState } from "react";
import { doc, onSnapshot, runTransaction } from "firebase/firestore";
import { db } from "@/src/lib/firebase";
import { useFirebaseIdToken } from "@/src/hooks/useFirebaseIdToken";
import { useUploadThing } from "@/src/utils/uploadthing";
import { readCelebrationImages, celebrationUploadKey, isFreshCelebrationDraft, celebrationRatio, CELEBRATION_MAX_BYTES, CELEBRATION_MAX_IMAGES, type CelebrationImage } from "@/src/services/home/CelebrationImages";

export default function AdminCelebrationImagesCard({ seasonId, competitionId }: { seasonId: string; competitionId: string }) {
  // Parent remounts this component on competition/season changes.
  const [published, setPublished] = useState<CelebrationImage[] | null>(null);
  const [draft, setDraft] = useState<CelebrationImage[]>([]);
  const [base, setBase] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { idToken } = useFirebaseIdToken();
  const { startUpload } = useUploadThing("celebrationImageUploader", {
    headers: (): Record<string, string> => idToken ? { Authorization: `Bearer ${idToken}` } : {},
  });
  const [uploadedAt, setUploadedAt] = useState<Record<string, number>>({});
  useEffect(() => onSnapshot(doc(db, "seasons", seasonId), snap => {
    if (!snap.exists() || snap.data().competitionId !== competitionId) {
      setPublished(null); setError("Stagione non disponibile."); return;
    }
    setPublished(readCelebrationImages(snap.data().celebrationImages));
  }, () => { setPublished(null); setError("Impossibile leggere le immagini."); }), [seasonId, competitionId]);
  const images = base === null ? published ?? [] : draft;
  const serialized = JSON.stringify(published);
  const conflict = base !== null && base !== serialized;

  function change(next: CelebrationImage[]) {
    if (base === null) setBase(serialized);
    setDraft(next);
  }
  async function upload(file: File, replaceId?: string) {
    if (!published || busy || !idToken || conflict || (!replaceId && images.length >= CELEBRATION_MAX_IMAGES)) return;
    setBusy(true); setError("");
    try {
      if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > CELEBRATION_MAX_BYTES) throw Error("Usa JPG, PNG o WebP fino a 10 MB.");
      const bitmap = await createImageBitmap(file);
      const ratio = celebrationRatio(bitmap.width, bitmap.height);
      bitmap.close();
      if (!ratio) throw Error("Formato ammesso: 1:1, 4:5 oppure 9:16.");
      const id = crypto.randomUUID();
      const startedAt = Date.now();
      const uploaded = (await startUpload([file]))?.[0];
      const url = uploaded?.ufsUrl ?? uploaded?.url;
      if (!uploaded || !url || celebrationUploadKey(url) !== uploaded.key)
        throw Error("Caricamento non riuscito o URL immagine non valido.");
      setUploadedAt(previous => ({ ...previous, [id]: startedAt }));
      const next = { id, url, ratio };
      const checked = readCelebrationImages([next]);
      if (checked.length !== 1) throw Error("URL immagine non valido.");
      change(replaceId ? images.map(item => item.id === replaceId ? next : item) : [...images, next]);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Caricamento non riuscito."); }
    finally { setBusy(false); }
  }
  async function publish() {
    if (busy || !published || base === null || conflict) return;
    setBusy(true); setError("");
    try {
      await runTransaction(db, async tx => {
        const target = doc(db, "seasons", seasonId);
        const snap = await tx.get(target);
        if (!snap.exists() || snap.data().competitionId !== competitionId ||
            JSON.stringify(readCelebrationImages(snap.data().celebrationImages)) !== base) throw Error("Immagini aggiornate altrove. Annulla e riprova.");
        // Fresh drafts must be published well before the 24h orphan cleanup.
        // Existing published references are not subject to this limit.
        const existing = new Map(readCelebrationImages(snap.data().celebrationImages).map(item => [item.id, item.url]));
        for (const item of draft) {
          if (existing.get(item.id) === item.url) continue;
          if (!isFreshCelebrationDraft(uploadedAt[item.id], Date.now()))
            throw Error("Caricamento scaduto. Sostituisci l'immagine prima di pubblicare.");
        }
        tx.update(target, { celebrationImages: draft });
      });
      setPublished(draft); setBase(null); setDraft([]); setUploadedAt({});
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Pubblicazione non riuscita."); }
    finally { setBusy(false); }
  }
  return <section className="rounded-[18px] border border-[#06142E]/10 bg-white p-5 space-y-3">
    <h2 className="text-sm font-black uppercase text-[#06142E]">Immagini celebrative</h2>
    <p className="text-xs font-bold text-[#06142E]/60">JPG, PNG, WebP · 1:1, 4:5, 9:16 · {images.length}/{CELEBRATION_MAX_IMAGES}</p>
    {images.map((image, i) => <div key={image.id} className="flex items-center gap-2 rounded-xl border p-2">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={image.url} alt={`Immagine ${i+1}`} className="h-20 w-16 rounded-lg object-contain" />
      <div className="flex flex-1 flex-wrap gap-2 text-xs font-bold">
        <button type="button" disabled={busy || conflict || !i} aria-label="Sposta prima" onClick={() => { const next = [...images]; [next[i-1],next[i]]=[next[i],next[i-1]]; change(next); }}>↑</button>
        <button type="button" disabled={busy || conflict || i===images.length-1} aria-label="Sposta dopo" onClick={() => { const next=[...images]; [next[i+1],next[i]]=[next[i],next[i+1]]; change(next); }}>↓</button>
        <label className="cursor-pointer rounded-lg bg-slate-100 p-2">Sostituisci<input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" disabled={busy || conflict || !idToken} onChange={e => { if(e.target.files?.[0]) void upload(e.target.files[0], image.id); e.currentTarget.value=""; }} /></label>
        <button type="button" className="text-red-700" disabled={busy || conflict} onClick={() => change(images.filter(item => item.id!==image.id))}>Rimuovi</button>
      </div>
    </div>)}
    <label className="block rounded-xl border border-dashed p-4 text-center text-xs font-black text-[#06142E]">Carica immagine<input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" disabled={busy || !published || !idToken || conflict || images.length >= CELEBRATION_MAX_IMAGES} onChange={e => { if(e.target.files?.[0]) void upload(e.target.files[0]); e.currentTarget.value=""; }} /></label>
    {conflict && <p role="alert" className="text-xs text-red-700">Immagini cambiate in un'altra sessione. Annulla le modifiche locali.</p>}
    {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
    <div className="flex gap-2">
      <button type="button" disabled={busy || !published || base===null || conflict} className="flex-1 rounded-xl bg-[#06142E] p-3 text-xs font-black text-white disabled:opacity-40" onClick={()=>void publish()}>{busy ? "Attendi..." : "Pubblica"}</button>
      <button type="button" disabled={busy || base===null} className="rounded-xl border p-3 text-xs font-bold disabled:opacity-40" onClick={()=>{setBase(null);setDraft([]);setUploadedAt({});setError("");}}>Annulla</button>
    </div>
  </section>;
}
