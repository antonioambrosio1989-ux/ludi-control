"use client";
import { useRef, useState } from "react";
import { auth } from "@/src/lib/firebase";
import type { GalleryAlbum } from "@/src/lib/gallery/model";

type Progress = { kind: "publish" | "withdraw"; processed: number; total: number };
export default function PublicationControls({album,blocked,onBusyChange,onDone}:{album:GalleryAlbum;blocked:boolean;onBusyChange:(busy:boolean)=>void;onDone:()=>void}) {
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const [progress,setProgress] = useState<Progress|null>(null);
  const running=useRef(false);
  const stop=useRef(false);
  const activeJob=progress ?? album.publicationJob;
  async function run(action:"publish"|"withdraw"|"step") {
    if (running.current || blocked) return;
    if (action==="publish" && !window.confirm("Pubblicare le miniature e le anteprime di questo album? Le fotografie HD resteranno private.")) return;
    if (action==="withdraw" && !window.confirm("Ritirare l’album e rimuovere le copie pubbliche? Le fotografie private saranno conservate.")) return;
    const currentUser=auth.currentUser;
    if(!currentUser){setError("Accedi nuovamente.");return;}
    const user=currentUser;
    running.current=true;stop.current=false;setBusy(true);onBusyChange(true);setError("");setProgress(null);
    async function api(nextAction:string) {
      const send=async(force:boolean)=>{
        if(auth.currentUser?.uid!==user.uid)throw new Error("Sessione cambiata.");
        const token=await user.getIdToken(force);
        if(auth.currentUser?.uid!==user.uid)throw new Error("Sessione cambiata.");
        return fetch("/api/admin/fotogallery/publication",{method:"POST",headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},body:JSON.stringify({albumId:album.albumId,seasonId:album.seasonId,competitionId:album.competitionId,action:nextAction})});
      };
      let r=await send(false);if(r.status===401||r.status===403)r=await send(true);
      const data=await r.json();if(!r.ok)throw new Error(data.error||"Operazione non riuscita.");
      return data as {done:boolean;job:Progress};
    }
    try {
      let result=await api(action);
      setProgress(result.job);onDone();
      while(!result.done&&!stop.current){result=await api("step");setProgress(result.job);}
      if(result.done)setProgress(null);
    } catch(e){setError(e instanceof Error?e.message:"Operazione interrotta.");}
    finally{running.current=false;setBusy(false);onBusyChange(false);onDone();}
  }
  const transitioning=album.status==="publishing"||album.status==="withdrawing";
  return <div className="mt-4 space-y-3 border-t pt-4">
    {activeJob&&(transitioning||busy)&&<div className="space-y-1"><p className="text-sm font-bold">{activeJob.kind==="publish"?"Fotografie preparate":"Copie pubbliche rimosse"}: {activeJob.processed} / {activeJob.total}</p><progress className="w-full" max={Math.max(1,activeJob.total)} value={Math.min(activeJob.processed,activeJob.total)}/></div>}
    {error&&<p role="alert" className="rounded-lg bg-red-50 p-2 text-sm text-red-700">{error}</p>}
    <div className="flex flex-wrap gap-2">
      {album.status==="draft"&&<button type="button" disabled={busy||blocked||!album.coverPhotoId||album.photoCount<1} onClick={()=>void run("publish")} className="rounded-lg bg-green-700 px-4 py-2 font-bold text-white disabled:opacity-40">Pubblica album</button>}
      {album.status==="published"&&<button type="button" disabled={busy||blocked} onClick={()=>void run("withdraw")} className="rounded-lg border px-4 py-2 font-bold disabled:opacity-40">Ritira e modifica</button>}
      {transitioning&&!busy&&<button type="button" disabled={blocked} onClick={()=>void run("step")} className="rounded-lg bg-[#06142E] px-4 py-2 font-bold text-white disabled:opacity-40">Riprendi operazione</button>}
      {album.status==="publishing"&&!busy&&<button type="button" disabled={blocked} onClick={()=>void run("withdraw")} className="rounded-lg border px-4 py-2">Annulla pubblicazione</button>}
      {busy&&<button type="button" onClick={()=>{stop.current=true;}} className="rounded-lg border px-4 py-2">Sospendi dopo il gruppo</button>}
    </div>
    {album.status==="draft"&&!album.coverPhotoId&&<p className="text-xs text-gray-500">Scegli una copertina prima di pubblicare.</p>}
    {album.status==="published"&&<p className="text-xs text-gray-500">Per aggiungere foto o cambiare copertina, ritira l’album e pubblicalo nuovamente.</p>}
    {album.status==="published"&&album.publicCoverUrl&&<a href={album.publicCoverUrl} target="_blank" rel="noreferrer" className="block text-sm font-bold underline">Apri anteprima pubblica</a>}
    {album.status==="published"&&<p className="text-xs text-gray-500">Copie pubbliche: {((album.publicStorageBytes??0)/1e6).toFixed(2)} MB aggiuntivi. JPEG HD sempre privati.</p>}
  </div>;
}
