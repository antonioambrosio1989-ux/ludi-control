"use client";
import { useEffect, useState } from "react";
import GalleryStoragePanel from "./GalleryStoragePanel";
import GalleryMaintenancePanel from "./GalleryMaintenancePanel";
import GalleryUploader from "./GalleryUploader";
import DeletionControls from "./DeletionControls";
import GalleryManager from "./GalleryManager";
import PublicationControls from "./PublicationControls";
import AppShell from "@/components/ui/AppShell";
import { useCompetition } from "@/src/contexts/CompetitionContext";
import { useFirebaseIdToken } from "@/src/hooks/useFirebaseIdToken";
import { galleryAlbumId, type GalleryMatch, type GalleryAlbum } from "@/src/lib/gallery/model";

export default function AdminGalleryScreen() {
  const { currentSeason, selectedCompetitionId, isLoading, error } = useCompetition();
  const { idToken, isLoading: authLoading } = useFirebaseIdToken();
  return <AppShell><header className="my-6"><p className="text-xs font-black uppercase tracking-widest text-[#06142E]/40">Centro di controllo</p><h1 className="mt-1 text-3xl font-black uppercase text-[#06142E]">Fotogallery</h1><p className="mt-2 text-sm text-[#06142E]/60">Album fotografici delle partite della competizione attiva.</p></header>
    {idToken && <><GalleryStoragePanel token={idToken}/><GalleryMaintenancePanel token={idToken}/></>}
    {error ? <p role="alert">{error}</p> : isLoading || authLoading ? <p>Caricamento…</p> : !currentSeason || !selectedCompetitionId ? <p>Nessuna stagione in corso.</p> : !idToken ? <p>Accesso richiesto.</p> : <Gallery key={`${selectedCompetitionId}:${currentSeason.id}`} seasonId={currentSeason.id} competitionId={selectedCompetitionId} token={idToken}/>}
  </AppShell>;
}
function Gallery({seasonId,competitionId,token}:{seasonId:string;competitionId:string;token:string}) {
  const [data,setData] = useState<{matches:GalleryMatch[];albums:GalleryAlbum[]} | null>(null);
  const [selected,setSelected] = useState("");
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const [revision,setRevision] = useState(0);
  useEffect(()=>{
    const controller = new AbortController();
    const query = new URLSearchParams({seasonId,competitionId});
    fetch(`/api/admin/fotogallery?${query}`,{headers:{Authorization:`Bearer ${token}`},signal:controller.signal,cache:"no-store"})
      .then(async r=>{const json=await r.json();if(!r.ok)throw new Error(json.error);return json;})
      .then(json=>{if(!controller.signal.aborted){setData(json);setError("");}})
      .catch(e=>{if(!controller.signal.aborted)setError(e.message||"Errore di caricamento.");});
    return ()=>controller.abort();
  },[seasonId,competitionId,token,revision]);
  const match = data?.matches.find(m=>`${m.phase}:${m.id}`===selected);
  const existing = match && data?.albums.find(a=>a.albumId===galleryAlbumId(seasonId,match.phase,match.id));
  async function create() {
    if(!match||existing||busy)return;
    setBusy(true);setError("");
    try {
      const r=await fetch("/api/admin/fotogallery",{method:"POST",headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},body:JSON.stringify({seasonId,competitionId,matchId:match.id,phase:match.phase})});
      const json=await r.json();if(!r.ok)throw new Error(json.error);setRevision(v=>v+1);
    } catch(e){setError(e instanceof Error?e.message:"Errore creazione album.");} finally{setBusy(false);}
  }
  return <div className="space-y-5"><section className="rounded-2xl bg-white p-5 shadow-sm"><h2 className="text-lg font-black">Nuovo album</h2><label className="mt-4 block text-sm font-bold" htmlFor="gallery-match">Partita</label><select id="gallery-match" className="mt-2 w-full rounded-xl border p-3" value={selected} disabled={busy||!data} onChange={e=>setSelected(e.target.value)}><option value="">Seleziona partita</option>{data?.matches.map(m=><option key={`${m.phase}:${m.id}`} value={`${m.phase}:${m.id}`}>{m.date} · {m.time} · {m.homeName} – {m.awayName}{m.phase==="final"?" · Final Stage":""}</option>)}</select>
  {match&&<div className="mt-4 flex items-center justify-center gap-4 rounded-xl bg-gray-100 p-4"><Team name={match.homeName} logo={match.homeLogo}/><span className="font-black">VS</span><Team name={match.awayName} logo={match.awayLogo}/></div>}
  <button type="button" className="mt-4 w-full rounded-xl bg-[#06142E] p-3 font-bold text-white disabled:opacity-40" disabled={!match||busy||!!existing} onClick={create}>{busy?"Salvataggio…":existing?"Album già presente":"Crea album in bozza"}</button><p className="mt-3 text-xs text-gray-500">Crea una bozza e carica le fotografie nella relativa scheda.</p></section>
  {error&&<p role="alert" className="rounded-xl bg-red-50 p-3 text-red-700">{error}</p>}
  <section className="rounded-2xl bg-white p-5 shadow-sm"><h2 className="text-lg font-black">Album della competizione</h2>{!data&&!error?<p>Caricamento…</p>:data?.albums.length===0?<p className="mt-3 text-sm text-gray-500">Nessun album creato.</p>:data?.albums.slice().sort((a,b)=>`${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`)).map(a=><AlbumCard key={a.albumId} album={a} token={token} onDone={()=>setRevision(v=>v+1)}/>)}</section></div>;
}
function Team({name,logo}:{name:string;logo:string}) {
  return <div className="flex min-w-0 flex-1 flex-col items-center gap-2">{logo&&
    // eslint-disable-next-line @next/next/no-img-element
    <img src={logo} alt="" className="h-14 w-14 object-contain"/>}<span className="text-center text-sm font-bold">{name}</span></div>;
}

function AlbumCard({album,token,onDone}:{album:GalleryAlbum;token:string;onDone:()=>void}) {
  const [copyMessage,setCopyMessage]=useState("");
  const [uploadBusy,setUploadBusy]=useState(false);
  const [publicationBusy,setPublicationBusy]=useState(false);
  const [deletionBusy,setDeletionBusy]=useState(false);
  const [selectedPhotos,setSelectedPhotos]=useState<string[]>([]);
  const label={deleting:"Eliminazione in corso",draft:"Bozza",published:"Pubblicato",publishing:"Pubblicazione in corso",withdrawing:"Ritiro in corso"}[album.status];
  return <article className="mt-3 rounded-xl border p-3"><div className="flex items-center justify-between gap-3"><p className="font-bold">{album.homeName} – {album.awayName}</p><span className="rounded-full bg-gray-100 px-2 py-1 text-xs">{label}</span></div><p className="mt-1 text-xs text-gray-500">{album.date} · {album.photoCount} foto · {((album.storageBytes??0)/1e6).toFixed(2)} MB privati</p>{album.status==="published"&&!album.href&&<p role="status" className="mt-2 text-sm text-amber-700">Link diretto non disponibile: verifica stagione, codici squadra e eventuali duplicati.</p>}{album.status==="published"&&album.href&&<div className="mt-3 space-y-2"><input readOnly aria-label="Link album" className="w-full rounded border p-2 text-xs" value={`https://ludisleague.it${album.href}`} onFocus={e=>e.target.select()}/><button type="button" className="rounded border px-3 py-2 font-bold" onClick={async()=>{try{await navigator.clipboard.writeText(`https://ludisleague.it${album.href}`);setCopyMessage("Link copiato");}catch{setCopyMessage("Seleziona e copia il link manualmente");}}}>Copia link album</button><p role="status">{copyMessage}</p></div>}<GalleryManager key={album.photoCount} album={album} token={token} onDone={onDone} selectedPhotos={selectedPhotos} onSelect={setSelectedPhotos} blocked={uploadBusy||publicationBusy||deletionBusy||album.status==="deleting"}/><DeletionControls album={album} selected={selectedPhotos} blocked={uploadBusy||publicationBusy} onBusyChange={setDeletionBusy} onDone={()=>{setSelectedPhotos([]);onDone();}}/>{album.status==="draft"&&<GalleryUploader albumId={album.albumId} seasonId={album.seasonId} competitionId={album.competitionId} token={token} onDone={onDone} blocked={publicationBusy||deletionBusy} onBusyChange={setUploadBusy}/>}<PublicationControls album={album} blocked={uploadBusy||deletionBusy} onBusyChange={setPublicationBusy} onDone={onDone}/></article>;
}
