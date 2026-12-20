"use client";
import { useEffect, useRef, useState } from "react";
import { auth } from "@/src/lib/firebase";
import { CLEANUP_PREVIEW_MAX_PLAYERS, parseCleanupPreviewSelection, parseExpandedCleanupPreviewResult, cleanupPreviewGroupLabel, cleanupPreviewReasonLabel, type CleanupPreviewResult } from "@/src/services/player/PlayerCleanupPreviewModel";

type Props={competitionId:string;players:{playerId:string;firstName:string;lastName:string}[];onDemoArchive?:(ids:string[])=>Promise<void>;onAutonomousPrepare?:()=>void;autonomousProduction?:boolean};
/** Parent keys this component by the exact selection: changing it discards previews and aborts in-flight reads. */
export default function PlayerCleanupSelectionPreview({competitionId,players,onDemoArchive,onAutonomousPrepare,autonomousProduction}:Props){
 const [result,setResult]=useState<CleanupPreviewResult|null>(null);
 const [busy,setBusy]=useState(false);
 const [archiving,setArchiving]=useState(false);
 const archiveLock=useRef(false);
 const [error,setError]=useState("");
 const active=useRef<AbortController|null>(null);
 const disabled=players.length<1||players.length>CLEANUP_PREVIEW_MAX_PLAYERS;
 useEffect(()=>()=>{active.current?.abort();},[]);
 async function preview(){
   if(disabled||active.current)return;
   const controller=new AbortController();active.current=controller;
   setResult(null);setBusy(true);setError("");
   try{
     const selection=parseCleanupPreviewSelection(competitionId,players.map(p=>p.playerId));
     const user=auth.currentUser;if(!user)throw Error("Sessione scaduta. Accedi nuovamente.");
     const token=await user.getIdToken();
     if(controller.signal.aborted)return;
     const params=new URLSearchParams({competitionId:selection.competitionId});
     for(const id of selection.playerIds)params.append("playerId",id);
     const response=await fetch("/api/admin/player-cleanup-preview?"+params.toString(),{method:"GET",cache:"no-store",headers:{Authorization:`Bearer ${token}`},signal:controller.signal});
     if(!response.ok){
       if(response.status===401||response.status===403)throw Error("Accesso amministratore non autorizzato.");
       throw Error("Simulazione incompleta. Nessun piano utilizzabile: riprova.");
     }
     const parsed=parseExpandedCleanupPreviewResult(await response.json(),selection);
     if(!controller.signal.aborted)setResult(parsed);
   }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:"Simulazione non riuscita.");}
   finally{if(active.current===controller){active.current=null;if(!controller.signal.aborted)setBusy(false);}}
 }
 function exportSelection(){
   if(onDemoArchive||onAutonomousPrepare||result?.batch.status!=="compatible"||busy||archiving)return;
   const selection=parseCleanupPreviewSelection(competitionId,players.map(p=>p.playerId));
   const url=URL.createObjectURL(new Blob([JSON.stringify({kind:"ludi-cleanup-selection-v1",...selection},null,2)],{type:"application/json"}));
   const a=document.createElement("a");a.href=url;a.download="ludi-cleanup-selection.json";a.click();
   window.setTimeout(()=>URL.revokeObjectURL(url),1000);
 }
 async function archive(){
   if(!onDemoArchive||result?.batch.status!=="compatible"||archiveLock.current||busy)return;
   if(!window.confirm("Archiviare i profili sintetici selezionati nell’emulatore? I dati reali non saranno toccati."))return;
   archiveLock.current=true;setArchiving(true);setError("");
   try{await onDemoArchive(players.map(p=>p.playerId));}
   catch(e){setResult(null);setError(e instanceof Error?e.message:"Operazione demo non confermata. Controlla il registro.");}
   finally{archiveLock.current=false;setArchiving(false);}
 }
 return <div className="mt-3 space-y-3">
   {players.length>CLEANUP_PREVIEW_MAX_PLAYERS&&<p className="text-xs font-semibold text-amber-900">Seleziona al massimo {CLEANUP_PREVIEW_MAX_PLAYERS} giocatori per una singola simulazione.</p>}
   <button type="button" disabled={disabled||busy||archiving} onClick={()=>void preview()} className="w-full rounded-xl bg-[#06142E] px-4 py-3 text-xs font-black uppercase text-white disabled:opacity-40">{busy?"Simulazione in corso…":result?"Ripeti simulazione":"Simula eliminazione"}</button>
   {error&&<p role="alert" className="rounded-lg bg-red-50 p-3 text-xs font-semibold text-red-800">{error}</p>}
   {result&&<div className="space-y-2" aria-live="polite">
     <p className="text-xs font-semibold text-slate-600">{result.inventory?result.inventory.observedRoots+" raccolte radice rilevate · "+result.inventory.knownGroups+" gruppi noti":"Inventario interrotto"} · {result.documentsRead.toLocaleString("it-IT")} documenti letti · nessuna scrittura</p>
     {result.outcomes.map(o=>{
       const p=players.find(p=>p.playerId===o.playerId);
       return <div key={o.playerId} className={`rounded-lg border p-3 ${o.status==="compatible"?"border-emerald-200 bg-emerald-50":"border-red-200 bg-red-50"}`}>
         <p className="text-sm font-bold text-[#06142E]">{p? p.lastName+" "+p.firstName:o.playerId}</p>
         {o.status==="compatible"?<><p className="text-xs font-bold text-emerald-800">Piano compatibile</p><p className="text-xs font-semibold text-slate-700">{cleanupPreviewGroupLabel(o)}</p><p className="text-xs text-slate-700">{o.appearances} presenze · {o.reports} tabellini da convertire · {o.documents} documenti coinvolti</p></>:<><p className="text-xs font-bold text-red-800">Piano bloccato</p><p className="text-xs text-red-800">{cleanupPreviewReasonLabel(o.reason)}</p></>}
       </div>;
     })}
     <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-[#06142E]">
       <p className="font-black">{result.batch.status==="compatible"?"Piano della selezione compatibile":"Selezione bloccata"}</p>
       <p className="mt-1">{result.batch.status==="compatible"?`${result.batch.documents} documenti unici coinvolti. I tabellini condivisi vengono conteggiati una sola volta.`:cleanupPreviewReasonLabel(result.batch.reason)}</p>
       <p className="mt-2 text-slate-600">Esito non autorizzativo: sottoraccolte sconosciute e scritture concorrenti non certificate. {autonomousProduction?"Il piano operativo sarà ricalcolato dal worker prima della conferma.":onDemoArchive||onAutonomousPrepare?"Si può procedere solo con archiviazione sintetica in emulatore.":"Esporta la selezione per la manutenzione controllata. Nessuna eliminazione dal sito."}</p>
       {!onDemoArchive&&!onAutonomousPrepare&&result.batch.status==="compatible"&&<button type="button" disabled={busy||archiving} onClick={exportSelection} className="mt-3 rounded-xl bg-[#06142E] px-4 py-3 text-white font-bold">Esporta selezione per manutenzione</button>}
       {onAutonomousPrepare&&result.batch.status==="compatible"&&<button type="button" disabled={busy||archiving} onClick={onAutonomousPrepare} className="mt-3 rounded-xl bg-[#06142E] px-4 py-3 text-white font-bold">Prepara selezione {autonomousProduction?"":"(DEMO)"}</button>}
       {onDemoArchive&&result.batch.status==="compatible"&&<button type="button" disabled={archiving||busy} onClick={()=>void archive()} className="mt-3 rounded-xl bg-[#06142E] px-4 py-3 text-white font-bold">{archiving?"Archiviazione demo in corso…":"Archivia selezionati (DEMO)"}</button>}
     </div>
   </div>}
 </div>;
}
