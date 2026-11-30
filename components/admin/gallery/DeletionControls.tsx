"use client";
import {useEffect,useRef,useState} from "react";
import {auth} from "@/src/lib/firebase";
import type {GalleryAlbum} from "@/src/lib/gallery/model";
type Progress={kind:"photos"|"album";processed:number;total:number};
export default function DeletionControls({album,selected,blocked,onBusyChange,onDone}:{album:GalleryAlbum;selected:string[];blocked:boolean;onBusyChange:(v:boolean)=>void;onDone:()=>void}){
 const running=useRef(false),stop=useRef(false);
 const [busy,setBusy]=useState(false),[error,setError]=useState(""),[progress,setProgress]=useState<Progress|null>(null);
 const [clock,setClock]=useState(()=>Date.now());
 const [serverRetry,setServerRetry]=useState<{until:number;offset:number}|null>(null);
 const until=Math.max(album.uploadUntil??0,serverRetry?.until??0);
 const remaining=Math.max(0,Math.ceil((until-clock-(serverRetry?.offset??0))/1000));
 useEffect(()=>{const timer=window.setInterval(()=>setClock(Date.now()),1000);return()=>window.clearInterval(timer);},[]);
 const waiting=album.status==="draft"&&remaining>0;
 const countdown=`${Math.floor(remaining/60)}:${String(remaining%60).padStart(2,"0")}`;
 async function run(action:"photos"|"album"|"step"){
  if(running.current||blocked||(action!=="step"&&waiting))return;
  if(action==="photos"&&(!selected.length||selected.length>200))return;
  if(action!=="step"&&!window.confirm(action==="album"?`Eliminare definitivamente l’album ${album.homeName} – ${album.awayName} e tutte le fotografie?`:`Eliminare definitivamente ${selected.length} fotografie, incluse le versioni HD?`))return;
  const user=auth.currentUser;if(!user){setError("Accedi nuovamente.");return;}
  running.current=true;stop.current=false;setBusy(true);onBusyChange(true);setError("");
  async function api(next:string){
   const send=async(force:boolean)=>{if(auth.currentUser?.uid!==user!.uid)throw new Error("Sessione cambiata.");const token=await user!.getIdToken(force);if(auth.currentUser?.uid!==user!.uid)throw new Error("Sessione cambiata.");return fetch("/api/admin/fotogallery/deletion",{method:"POST",headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},body:JSON.stringify({albumId:album.albumId,seasonId:album.seasonId,competitionId:album.competitionId,action:next,photoIds:next==="photos"?selected:undefined})});};
   let r=await send(false);if(r.status===401||r.status===403)r=await send(true);const j=await r.json();if(!r.ok){if(typeof j.retryAt==="number"&&typeof j.serverNow==="number"){const now=Date.now();setClock(now);setServerRetry({until:j.retryAt,offset:j.serverNow-now});throw new Error("Attendi la scadenza degli URL di caricamento.");}throw new Error(j.error||"Eliminazione non riuscita.");}return j as {done:boolean;job:Progress};
  }
  try{let result=await api(action);setProgress(result.job);while(!result.done&&!stop.current){result=await api("step");setProgress(result.job);}if(result.done)setProgress(null);}
  catch(e){setError(e instanceof Error?e.message:"Operazione interrotta.");}
  finally{running.current=false;setBusy(false);onBusyChange(false);onDone();}
 }
 const job=progress??album.deletionJob;
 if(album.status!=="draft"&&album.status!=="deleting"&&!busy&&!error)return null;
 return <div className="mt-4 space-y-2 border-t pt-4"><p className="text-sm font-bold text-red-700">Eliminazione definitiva</p>{job&&(busy||album.status==="deleting")&&<><p className="text-sm">Fotografie rimosse: {job.processed} / {job.total}</p><progress className="w-full" max={Math.max(1,job.total)} value={job.processed}/><p className="text-xs">La pulizia dei file residui può continuare dopo il conteggio.</p></>}{waiting&&<p role="status" className="text-sm text-amber-700">Eliminazione disponibile tra <strong>{countdown}</strong>. Gli URL di caricamento devono scadere prima della cancellazione.</p>}{error&&error!=="Attendi la scadenza degli URL di caricamento."&&<p role="alert" className="text-sm text-red-700">{error}</p>}{album.status==="draft"&&!busy&&<div className="flex flex-wrap gap-2"><button type="button" className="rounded border border-red-700 px-3 py-2 text-red-700 disabled:opacity-40" disabled={blocked||waiting||!selected.length||selected.length>200} onClick={()=>void run("photos")}>Elimina selezionate ({selected.length})</button><button type="button" disabled={blocked||waiting} className="rounded bg-red-700 px-3 py-2 text-white disabled:opacity-40" onClick={()=>void run("album")}>Elimina album</button></div>}{selected.length>200&&<p className="text-xs">Elimina al massimo 200 foto selezionate per operazione.</p>}{album.status==="deleting"&&!busy&&<button type="button" disabled={blocked} onClick={()=>void run("step")} className="rounded border p-2">Riprendi eliminazione</button>}{busy&&<button type="button" onClick={()=>{stop.current=true;}} className="rounded border p-2">Sospendi dopo il gruppo</button>}</div>;
}
