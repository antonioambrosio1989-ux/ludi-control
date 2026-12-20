"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import {auth} from "@/src/lib/firebase";
import {parseCleanupJobMutation,type CleanupAction,type CleanupDetail,type CleanupJobStatus} from "@/src/services/player/PlayerCleanupAutonomousClient";
import {cleanupElapsed,parseDispatchAccepted,parseDispatchDetail,parseDispatchList,type DispatchDetail,type DispatchPhase,type DispatchRequest,type DispatchStatus} from "@/src/services/player/PlayerCleanupAsyncClient";
import type {CleanupDraft} from "./PlayerCleanupAutonomousPanel";
const endpoint="/api/admin/player-cleanup-autonomous";
const btn="rounded-xl border border-[#06142E]/15 bg-white px-3 py-2 text-xs font-bold text-[#06142E] disabled:opacity-40";
const primary="rounded-xl bg-[#06142E] px-4 py-3 text-xs font-black text-white disabled:opacity-40";
const labels:Record<DispatchStatus,string>={pending:"In attesa del worker",running:"In elaborazione",succeeded:"Richiesta elaborata",review_required:"Verifica necessaria"};
const jobs:Record<CleanupJobStatus,string>={awaiting_confirmation:"Da confermare",queued:"Confermato",claimed:"Preso in carico",mutation_started:"Operazione iniziata",review_required:"Verifica necessaria",cancelled:"Annullato",aborted_before_mutation:"Interrotto prima della scrittura",committed:"Completato",recovered_without_commit:"Recuperato senza modifiche"};
const actionLabel=(a:CleanupAction)=>a==="archive"?"Archiviazione":"Ripristino";
const phaseLabel=(p:DispatchPhase)=>p==="prepare"?"Preparazione":"Esecuzione";
async function request(query="",body?:object){
 const user=auth.currentUser;if(!user)throw Error("Sessione scaduta.");
 const token=await user.getIdToken();
 if(auth.currentUser!==user)throw Error("Sessione cambiata.");
 const response=await fetch(endpoint+query,{method:body?"POST":"GET",cache:"no-store",...(!body?{signal:AbortSignal.timeout(20000)}:{}),
  headers:{Authorization:"Bearer "+token,...(body?{"Content-Type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{})});
 if(!response.ok)throw Error("Esito non verificato. Aggiorna il registro prima di proseguire.");
 const data:unknown=await response.json();
 if(auth.currentUser!==user)throw Error("Sessione cambiata.");
 return data;
}
// Production and isolated demo share presentation; authorization stays on the server.
export default function PlayerCleanupAsyncPanel({competitionId,draft,onCommitted,production=false}:{competitionId:string;draft:CleanupDraft|null;onCommitted:()=>void;production?:boolean}){
 const [detail,setDetail]=useState<DispatchDetail|null>(null);
 const [rows,setRows]=useState<DispatchRequest[]>([]);
 const [next,setNext]=useState<string|null>(null);
 const [loaded,setLoaded]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState("");
 const [now,setNow]=useState(()=>Date.now()),[lastRead,setLastRead]=useState<number|null>(null);
 const [polling,setPolling]=useState(false),[stale,setStale]=useState(false);
 const pollTask=useRef<Promise<void>|null>(null);
 const lock=useRef(false),seenCommits=useRef(new Set<string>());
 const commitCallback=useRef(onCommitted);
 useEffect(()=>{commitCallback.current=onCommitted;},[onCommitted]);
 const perform=useCallback(async(task:()=>Promise<void>,readOnly=false)=>{
  if(lock.current)return;
  lock.current=true;setBusy(true);setError("");
  try{
   if(pollTask.current){
    if(!readOnly)return;
    await pollTask.current;
   }
   await task();
  }
  catch(e){setStale(true);setLastRead(null);setDetail(null);setRows([]);setNext(null);setLoaded(false);setError(e instanceof Error?e.message:"Esito sconosciuto. Aggiorna il registro.");}
  finally{lock.current=false;setBusy(false);}
 },[]);
 const open=useCallback(async(jobId:string,phase:DispatchPhase)=>{
  const d=parseDispatchDetail(await request("?"+new URLSearchParams({jobId,phase})),jobId,phase,production);
  setDetail(d);setLastRead(Date.now());setNow(Date.now());setStale(false);setError("");
  if(d.authoritative?.job.status==="committed"&&!seenCommits.current.has(jobId)){
   seenCommits.current.add(jobId);commitCallback.current();
  }
 },[production]);
 async function list(after?:string){
  const q=new URLSearchParams({view:"requests",...(after?{afterRequest:after}:{})});
  const r=parseDispatchList(await request("?"+q),production);setRows(r.requests);setNext(r.nextCursor);setLoaded(true);if(!detail&&!r.requests.some(v=>["pending","running","review_required"].includes(v.status)))setStale(false);
 }
 async function prepare(action:CleanupAction,ids:string[],comp:string){
  const jobId=crypto.randomUUID();
  const r=parseDispatchAccepted(await request("",{operation:"dispatchPrepare",jobId,action,competitionId:comp,playerIds:ids}),jobId,"prepare",production);
  setDetail({request:r,authoritative:null,executionRequest:null});setNow(Date.now());setLastRead(Date.now());setStale(false);setRows([]);setNext(null);setLoaded(false);
 }
 async function mutate(operation:"confirm"|"cancel"|"recover",d:CleanupDetail){
  const expected:Record<typeof operation,CleanupJobStatus[]>={confirm:["queued"],cancel:["cancelled"],recover:["committed","recovered_without_commit"]};
  parseCleanupJobMutation(await request("",{operation,jobId:d.job.jobId,...(operation!=="cancel"?{planDigest:d.job.planDigest}:{})}),d,expected[operation],production);
  await open(d.job.jobId,detail!.request.phase);
 }
 async function execute(d:CleanupDetail){
  const r=parseDispatchAccepted(await request("",{operation:"dispatchExecute",jobId:d.job.jobId,planDigest:d.job.planDigest}),d.job.jobId,"execute",production);
  setDetail({request:r,authoritative:d,executionRequest:null,playerNames:detail?.playerNames});setNow(Date.now());setLastRead(Date.now());setStale(false);setRows([]);setNext(null);setLoaded(false);
 }
 const r=detail?.request,d=detail?.authoritative,other=detail?.executionRequest;
 const reserved=production&&(r?.launchState==="reserved"||other?.launchState==="reserved");
 const pending=!!r&&([r,other].some(v=>v&&(v.status==="pending"||v.status==="running")&&v.expiresAtMs>now))&&d?.job.status!=="committed"&&d?.job.status!=="cancelled";
 const pollId=r?.jobId,pollPhase=other?"execute":r?.phase;
 // Only read polling. Never re-enqueue or repeat a mutation on reload, timer or error.
 useEffect(()=>{
  if(!pending||!pollId||!pollPhase)return;
   const timer=window.setInterval(()=>{
   if(lock.current||pollTask.current)return;
   setPolling(true);
   const task=open(pollId,pollPhase).catch((e:unknown)=>{
    if(!auth.currentUser||(e instanceof Error&&["Sessione cambiata.","Sessione scaduta."].includes(e.message))){setDetail(null);setRows([]);setNext(null);setLastRead(null);}
    setStale(true);setError("Aggiornamento non riuscito. Ultimo stato noto: non ripetere l’operazione.");
   }).finally(()=>{pollTask.current=null;setPolling(false);});
   pollTask.current=task;
  },4000);
  return ()=>window.clearInterval(timer);
 },[pending,pollId,pollPhase,open]);
 useEffect(()=>{
  if(!pollId)return;
  const timer=window.setInterval(()=>setNow(Date.now()),1000);
  return ()=>window.clearInterval(timer);
 },[pollId]);
 const same=d?.binding.competitionId===competitionId;
 const prepared=r?.phase==="prepare"&&r.status==="succeeded"&&!other&&!!d&&d.job.expiresAtMs>now;
 const uncertain=!!r&&(reserved||[r,other].some(v=>v&&(v.status==="review_required"||v.status==="running"||v.status==="pending"&&v.expiresAtMs<=now)));
 const mutationBusy=busy||polling||stale;
 return <section aria-label="Registro operazioni autonome" className="mt-4 space-y-3 rounded-xl border border-slate-200 bg-white p-4">
  <h3 className="text-sm font-black text-[#06142E]">Registro operazioni {production?"":"(DEMO asincrona)"}</h3>
  <p className="text-xs font-bold text-amber-900">{production?"Operazioni reali: conserva tabellini e backup. Conferma sempre il piano prima di eseguire.":"Solo dati sintetici. Nessuna eliminazione in produzione."}</p>
  {draft&&draft.competitionId===competitionId&&<div className="space-y-2 rounded-lg bg-slate-50 p-3">
   <p className="text-xs font-bold">Selezione da preparare</p>
   <ul className="text-xs">{draft.players.map(p=><li key={p.playerId}>{p.lastName} {p.firstName}</li>)}</ul>
   <button type="button" className={primary} disabled={mutationBusy||pending||(production&&uncertain)} onClick={()=>void perform(()=>prepare("archive",draft.players.map(p=>p.playerId),draft.competitionId))}>Genera piano di archiviazione {production?"":"(DEMO)"}</button>
  </div>}
  <div className="flex flex-wrap gap-2">
   <button type="button" className={btn} disabled={busy} onClick={()=>void perform(()=>list(),true)}>Aggiorna registro</button>
   {next&&<button type="button" className={btn} disabled={busy} onClick={()=>void perform(()=>list(next),true)}>Altre richieste</button>}
  </div>
  {error&&<p role="alert" className="rounded-lg bg-red-50 p-3 text-xs text-red-800">{error}</p>}
  {loaded&&!rows.length&&<p className="text-xs">Nessuna richiesta.</p>}
  {rows.map(v=><div key={v.jobId+"-"+v.phase} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3">
   <span className="text-xs">{phaseLabel(v.phase)} · {labels[v.status]}<br/><span className="break-all text-slate-500">{v.jobId}</span></span>
   <button type="button" className={btn} disabled={busy} onClick={()=>void perform(()=>open(v.jobId,v.phase),true)}>Apri {phaseLabel(v.phase).toLowerCase()}</button>
  </div>)}
  {r&&<div role="region" aria-label="Dettaglio richiesta" className="space-y-3 rounded-lg border border-slate-200 p-3">
   <p role="status" className="font-bold">{phaseLabel(other?"execute":r.phase)} · {labels[(other??r).status]}</p>
   <p className="break-all text-xs">Job: {r.jobId}</p>
   {reserved&&<p role="alert" className="text-xs text-amber-900">Lancio non ancora associato. Non ripetere: aggiorna il registro.</p>}
   {pending&&<div className="space-y-2 rounded-xl border border-sky-200 bg-sky-50 p-3 text-xs text-[#06142E]">
    <div className="flex items-center gap-2 font-bold">
     <span aria-hidden="true" className="h-4 w-4 shrink-0 rounded-full border-2 border-sky-200 border-t-sky-700 motion-safe:animate-spin"/>
     {(other??r).status==="pending"?"In attesa di avvio":"Verifiche in corso"}
     <span className="ml-auto tabular-nums">{cleanupElapsed((other??r).createdAtMs,now)}</span>
    </div>
    <p>{(other??r).status==="pending"?"Il worker deve ancora prendere in carico la richiesta.":"Il worker sta elaborando la richiesta. La scansione completa può richiedere diversi minuti."}</p>
    <p className="text-slate-600">Aggiornamento automatico in sola lettura. Puoi chiudere la pagina e ritrovare la richiesta nel registro.</p>
   </div>}
   {lastRead!==null&&<p className="text-xs text-slate-500">{stale?"Ultimo stato verificato":"Ultimo aggiornamento"}: {new Date(lastRead).toLocaleTimeString("it-IT")} {polling?" · Aggiornamento in corso…":""}</p>}
   {uncertain&&!pending&&d?.job.status!=="committed"&&<p className="text-xs text-amber-900">Non ripetere l’operazione. Verificare lo stato registrato.</p>}
   {d&&<>
    <p className="font-black text-[#06142E]">{actionLabel(d.job.action)} · {jobs[d.job.status]}</p>
    <p className="text-xs">{d.binding.competitionId} · {d.binding.playerIds.length} giocatori</p>
    <ul className="text-xs">{d.binding.playerIds.map(p=>{
     const fallback=draft?.players.find(e=>e.playerId===p);
     const name=detail?.playerNames?.find(e=>e.playerId===p)?.name??(fallback?[fallback.lastName,fallback.firstName].filter(Boolean).join(" "):"");
     return <li key={p} className="break-all">{name&&<span className="font-bold">{name} </span>}<span className="text-slate-500">{p}</span></li>;
    })}</ul>
    {r.phase==="prepare"&&r.result&&<p className="text-xs">{r.result.changedDocuments} documenti coinvolti</p>}
    <p className="break-all text-xs">Impronta piano: {d.job.planDigest}</p>
    <p className="text-xs">Scadenza conferma: {new Date(d.job.expiresAtMs).toLocaleString("it-IT")}</p>
    {d.job.commit&&<p className="text-xs font-bold text-emerald-800">{d.job.commit.changedDocuments} documenti · epoch {d.job.commit.epoch}</p>}
    {!same&&<p className="text-xs text-amber-900">Cambia competizione per gestire questa operazione.</p>}
    <div className="flex flex-wrap gap-2">
     {prepared&&d.job.status==="awaiting_confirmation"&&<button type="button" className={primary} disabled={mutationBusy||!same} onClick={()=>{if(!lock.current&&window.confirm("Confermare esattamente il piano visualizzato?"))void perform(()=>mutate("confirm",d));}}>Conferma piano {production?"":"(DEMO)"}</button>}
     {prepared&&d.job.status==="queued"&&<button type="button" className="rounded-xl bg-red-700 px-4 py-3 text-xs font-black text-white disabled:opacity-40" disabled={mutationBusy||!same} onClick={()=>{if(!lock.current&&window.confirm("Accodare "+actionLabel(d.job.action).toLowerCase()+(production?" dei giocatori selezionati?":" dei profili sintetici?")))void perform(()=>execute(d));}}>Esegui {actionLabel(d.job.action).toLowerCase()} {production?"":"(DEMO)"}</button>}
     {["awaiting_confirmation","queued"].includes(d.job.status)&&<button type="button" className={btn} disabled={mutationBusy||!same} onClick={()=>void perform(()=>mutate("cancel",d))}>Annulla operazione</button>}
     {["claimed","mutation_started","review_required"].includes(d.job.status)&&!pending&&<button type="button" className={btn} disabled={mutationBusy||!same} onClick={()=>{if(!lock.current&&window.confirm("Verificare e recuperare l’operazione interrotta?"))void perform(()=>mutate("recover",d));}}>Recupera operazione</button>}
     {d.job.status==="committed"&&d.job.action==="archive"&&<button type="button" className={primary} disabled={mutationBusy||!same} onClick={()=>void perform(()=>prepare("restore",d.binding.playerIds,d.binding.competitionId))}>Prepara ripristino gruppo {production?"":"(DEMO)"}</button>}
    </div>
   </>}
   <button type="button" className={btn} disabled={busy} onClick={()=>void perform(()=>open(r.jobId,other?"execute":r.phase),true)}>Aggiorna stato</button>
  </div>}
 </section>;
}
