"use client";
import {useRef,useState,useEffect} from "react";
import {auth} from "@/src/lib/firebase";
const variants=["thumb","preview","hd"] as const;
type Variant=typeof variants[number];
async function encode(bitmap:ImageBitmap,max:number,type:string,quality:number){
  const scale=Math.min(1,max/Math.max(bitmap.width,bitmap.height));
  const canvas=document.createElement("canvas");canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
  const ctx=canvas.getContext("2d");if(!ctx)throw new Error("Canvas non disponibile");ctx.fillStyle="#fff";ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
  try{return await new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b&&b.type===type?resolve(b):reject(new Error("Formato non supportato")),type,quality));}finally{canvas.width=0;canvas.height=0;}
}
export default function GalleryUploader({albumId,seasonId,competitionId,onDone,blocked=false,onBusyChange}:{albumId:string;seasonId:string;competitionId:string;token:string;onDone:()=>void;blocked?:boolean;onBusyChange?:(busy:boolean)=>void}){
 const [files,setFiles]=useState<File[]>([]),[busy,setBusy]=useState(false),[progress,setProgress]=useState({done:0,ok:0,duplicates:0,failed:0,bytes:0}),[message,setMessage]=useState("");
 const failed=useRef<File[]>([]);const controller=useRef<AbortController|null>(null);
 useEffect(()=>()=>controller.current?.abort(),[]);
 function select(list:FileList|null){if(!busy&&!blocked&&list){setFiles(Array.from(list));setMessage("");setProgress({done:0,ok:0,duplicates:0,failed:0,bytes:0});failed.current=[];}}
 async function run(queue:File[]){if(busy||blocked||!queue.length)return;setBusy(true);onBusyChange?.(true);setMessage("");failed.current=[];const abort=new AbortController();controller.current=abort;const p={done:0,ok:0,duplicates:0,failed:0,bytes:0};setProgress({...p});
  async function api(action:string,photoId:string,sizes?:Record<string,number>){const user=auth.currentUser;
    if(!user)throw new Error("Sessione scaduta: accedi nuovamente.");
    const request=async(force:boolean)=>{
      if(auth.currentUser?.uid!==user.uid)throw new Error("Sessione amministratore cambiata.");
      const freshToken=await user.getIdToken(force);
      if(auth.currentUser?.uid!==user.uid)throw new Error("Sessione amministratore cambiata.");
      return fetch("/api/admin/fotogallery/upload",{method:"POST",headers:{Authorization:`Bearer ${freshToken}`,"Content-Type":"application/json"},body:JSON.stringify({albumId,seasonId,competitionId,photoId,action,sizes}),signal:abort.signal});
    };
    let r=await request(false);
    if(r.status===401||r.status===403)r=await request(true);
    const j=await r.json();if(!r.ok)throw new Error(j.error);return j;}
  try{for(const file of queue){if(abort.signal.aborted)break;try{
    const digest=await crypto.subtle.digest("SHA-256",await file.arrayBuffer());const photoId=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,"0")).join("");
    const bitmap=await createImageBitmap(file);let blobs:Record<Variant,Blob>;
    try{blobs={thumb:await encode(bitmap,480,"image/webp",.75),preview:await encode(bitmap,1280,"image/webp",.8),hd:await encode(bitmap,2560,"image/jpeg",.95)};}finally{bitmap.close();}
    const result=await api("prepare",photoId,Object.fromEntries(variants.map(v=>[v,blobs[v].size])));
    if(result.duplicate){p.duplicates++;}else{
      for(const v of variants){const r=await fetch(result.urls[v],{method:"PUT",body:blobs[v],headers:{"Content-Type":blobs[v].type,"If-None-Match":"*"},signal:abort.signal});if(!r.ok&&r.status!==412)throw new Error(`R2 HTTP ${r.status}`);}
      const done=await api("finish",photoId);if(done.duplicate)p.duplicates++;else{p.ok++;p.bytes+=done.bytes;}
    }
  }catch(e){if(abort.signal.aborted)break;failed.current.push(file);p.failed++;setMessage(`${file.name}: ${e instanceof Error?e.message:"Errore"}`);}p.done++;setProgress({...p});}
  }finally{onBusyChange?.(false);if(!abort.signal.aborted){setBusy(false);onDone();}else{setBusy(false);setMessage("Caricamento interrotto. Riseleziona le foto per riprendere.");onDone();}}
 }
 return <div className="mt-4 space-y-3 border-t pt-4"><label className="block rounded-xl border border-dashed p-4 text-center" onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();select(e.dataTransfer.files);}}>Seleziona o trascina fotografie<input className="mt-2 block w-full text-sm" type="file" accept="image/jpeg,image/png,image/webp" multiple disabled={busy||blocked} onChange={e=>select(e.target.files)}/></label><p className="text-sm">{files.length} selezionate · {progress.done} elaborate · {progress.ok} caricate · {progress.duplicates} duplicate · {progress.failed} errori</p><p className="text-xs">{(progress.bytes/1e6).toFixed(2)} MB caricati</p><progress className="w-full" max={Math.max(1,files.length)} value={progress.done}/><div className="flex flex-wrap gap-2"><button type="button" disabled={busy||blocked||!files.length} onClick={()=>void run(files)} className="rounded-lg bg-[#06142E] px-4 py-2 text-white disabled:opacity-40">Carica foto</button>{busy&&<button type="button" onClick={()=>controller.current?.abort()}>Interrompi</button>}{!busy&&!blocked&&progress.failed>0&&<button type="button" onClick={()=>void run([...failed.current])}>Riprova errori</button>}</div>{message&&<p role="alert" className="text-sm text-red-700">{message}</p>}<p className="text-xs text-gray-500">Le immagini restano private fino alla pubblicazione.</p></div>;
}
