"use client";
import {useRef,useState} from "react";
import {auth} from "@/src/lib/firebase";
import {
  parseCleanupJobDetail,parseCleanupJobList,parseCleanupJobMutation,parseCleanupPrepared,
  type CleanupDetail,type CleanupAction,type CleanupJob,type CleanupJobStatus,
} from "@/src/services/player/PlayerCleanupAutonomousClient";

export type CleanupDraft={competitionId:string;players:{playerId:string;firstName:string;lastName:string}[]};
const endpoint="/api/admin/player-cleanup-autonomous";
const btn="rounded-xl border border-[#06142E]/15 bg-white px-3 py-2 text-xs font-bold text-[#06142E] disabled:opacity-40";
const primary="rounded-xl bg-[#06142E] px-4 py-3 text-xs font-black text-white disabled:opacity-40";
const label:Record<CleanupJobStatus,string>={
 awaiting_confirmation:"Da confermare",queued:"Confermato, pronto per esecuzione",claimed:"Preso in carico",mutation_started:"Operazione iniziata",review_required:"Verifica necessaria",cancelled:"Annullato",aborted_before_mutation:"Interrotto prima della scrittura",committed:"Completato",recovered_without_commit:"Recuperato senza modifiche",
};
const actionLabel=(a:CleanupAction)=>a==="archive"?"Archiviazione":"Ripristino";

async function request(query="",body?:object){
 const user=auth.currentUser;if(!user)throw Error("Sessione scaduta. Accedi nuovamente.");
 const token=await user.getIdToken();
 if(auth.currentUser!==user)throw Error("Sessione cambiata. Aggiorna il registro.");
 const response=await fetch(endpoint+query,{method:body?"POST":"GET",cache:"no-store",
  headers:{Authorization:"Bearer "+token,...(body?{"Content-Type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{})});
 if(!response.ok)throw Error(response.status===401||response.status===403?"Sessione non autorizzata.":"Operazione non confermata. Aggiorna il registro prima di riprovare.");
 if(auth.currentUser!==user)throw Error("Sessione cambiata. Aggiorna il registro.");
 return await response.json() as unknown;
}

/** Explicit test-only slot. The ordinary AdminPlayersScreen never enables it.
 * No automatic execution/retry on mount, errors, or reload. */
export default function PlayerCleanupAutonomousPanel({competitionId,draft,onCommitted}:{competitionId:string;draft:CleanupDraft|null;onCommitted:()=>void}){
 const [detail,setDetail]=useState<CleanupDetail|null>(null);
 const [documentCount,setDocumentCount]=useState<number|null>(null);
 const [jobs,setJobs]=useState<CleanupJob[]>([]);
 const [nextCursor,setNextCursor]=useState<string|null>(null);
 const [loaded,setLoaded]=useState(false);
 const [busy,setBusy]=useState(false),[error,setError]=useState("");
 const lock=useRef(false);
 async function perform(task:()=>Promise<void>){
  if(lock.current)return;
  lock.current=true;setBusy(true);setError("");
  try{await task();}
  catch(e){setDetail(null);setDocumentCount(null);setJobs([]);setNextCursor(null);setLoaded(false);setError(e instanceof Error?e.message:"Esito non verificato. Aggiorna il registro.");}
  finally{lock.current=false;setBusy(false);}
 }
 async function list(after?:string){
  const r=parseCleanupJobList(await request(after?"?"+new URLSearchParams({afterId:after}):""));
  setJobs(r.jobs);setNextCursor(r.nextCursor);setLoaded(true);
 }
 async function open(jobId:string){
  const d=parseCleanupJobDetail(await request("?"+new URLSearchParams({jobId})),jobId);
  setDetail(d);setDocumentCount(null);
 }
 async function prepare(a:CleanupAction,ids:string[],comp:string){
  const jobId=crypto.randomUUID();
  const result=parseCleanupPrepared(await request("",{operation:"prepare",jobId,action:a,competitionId:comp,playerIds:ids}),{jobId,action:a,competitionId:comp,playerIds:ids});
  setDetail(result);setDocumentCount(result.changedDocuments);
  setJobs([]);setNextCursor(null);setLoaded(false);
 }
 async function mutate(operation:"confirm"|"execute"|"cancel"|"recover",d:CleanupDetail){
  const expected:Record<typeof operation,CleanupJobStatus[]>={
   confirm:["queued"],execute:["committed"],cancel:["cancelled"],recover:["committed","recovered_without_commit"],
  };
  const body={operation,jobId:d.job.jobId,...(operation==="confirm"||operation==="recover"?{planDigest:d.job.planDigest}:{})};
  const r=parseCleanupJobMutation(await request("",body),d,expected[operation]);
  setDetail(r);setJobs([]);setNextCursor(null);setLoaded(false);
  if(r.job.status==="committed")onCommitted();
 }
 const d=detail;
 const sameCompetition=d?.binding.competitionId===competitionId;
 return <section aria-label="Registro operazioni autonome" className="mt-4 space-y-3 rounded-xl border border-slate-200 bg-white p-4">
  <h3 className="text-sm font-black text-[#06142E]">Registro operazioni (DEMO)</h3>
  <p className="text-xs font-bold text-amber-900">Solo dati sintetici. Nessuna eliminazione in produzione.</p>
  {draft&&draft.competitionId===competitionId&&<div className="space-y-2 rounded-lg bg-slate-50 p-3">
   <p className="text-xs font-bold">Selezione da preparare</p>
   <ul className="text-xs text-slate-700">{draft.players.map(p=><li key={p.playerId}>{p.lastName} {p.firstName}</li>)}</ul>
   <button type="button" className={primary} disabled={busy} onClick={()=>void perform(()=>prepare("archive",draft.players.map(p=>p.playerId),draft.competitionId))}>Genera piano di archiviazione (DEMO)</button>
  </div>}
  <div className="flex flex-wrap gap-2">
   <button type="button" className={btn} disabled={busy} onClick={()=>void perform(()=>list())}>Aggiorna registro</button>
   {nextCursor&&<button type="button" className={btn} disabled={busy} onClick={()=>void perform(()=>list(nextCursor))}>Altri job</button>}
  </div>
  {busy&&<p role="status" className="text-xs">Operazione in corso…</p>}
  {error&&<p role="alert" className="rounded-lg bg-red-50 p-3 text-xs text-red-800">{error}</p>}
  {loaded&&jobs.length===0&&<p className="text-xs text-slate-600">Nessuna operazione.</p>}
  {jobs.map(j=><div key={j.jobId} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3">
   <span className="min-w-0 text-xs">{actionLabel(j.action)} · {label[j.status]}<br/><span className="break-all text-slate-500">{j.jobId}</span></span>
   <button type="button" className={btn} disabled={busy} onClick={()=>void perform(()=>open(j.jobId))}>Apri {actionLabel(j.action).toLowerCase()}</button>
  </div>)}
  {d&&<div aria-label="Dettaglio operazione" className="space-y-3 rounded-lg border border-slate-200 p-3">
   <p className="font-black text-[#06142E]">{actionLabel(d.job.action)} · {label[d.job.status]}</p>
   <p className="break-all text-xs">Job: {d.job.jobId}</p>
   <p className="text-xs">{d.binding.competitionId} · {d.binding.playerIds.length} giocatori</p>
   <ul className="text-xs">{d.binding.playerIds.map(p=><li key={p} className="break-all">{draft?.players.find(e=>e.playerId===p)?.lastName} {draft?.players.find(e=>e.playerId===p)?.firstName} <span className="text-slate-500">{p}</span></li>)}</ul>
   {documentCount!==null&&<p className="text-xs">{documentCount} documenti coinvolti</p>}
   <p className="break-all text-xs">Impronta piano: {d.job.planDigest}</p>
   <p className="text-xs">Scadenza conferma: {new Date(d.job.expiresAtMs).toLocaleString("it-IT")}</p>
   {d.job.commit&&<p className="text-xs font-bold text-emerald-800">{d.job.commit.changedDocuments} documenti · epoch {d.job.commit.epoch}</p>}
   {!sameCompetition&&<p className="text-xs text-amber-900">Cambia competizione per gestire questa operazione.</p>}
   <div className="flex flex-wrap gap-2">
    {d.job.status==="awaiting_confirmation"&&<button type="button" className={primary} disabled={busy||!sameCompetition} onClick={()=>{if(!lock.current&&window.confirm("Confermare esattamente il piano DEMO visualizzato?"))void perform(()=>mutate("confirm",d));}}>Conferma piano (DEMO)</button>}
    {d.job.status==="queued"&&<button type="button" className="rounded-xl bg-red-700 px-4 py-3 text-xs font-black text-white disabled:opacity-40" disabled={busy||!sameCompetition} onClick={()=>{if(!lock.current&&window.confirm("Eseguire "+actionLabel(d.job.action).toLowerCase()+" dei profili sintetici?"))void perform(()=>mutate("execute",d));}}>Esegui {actionLabel(d.job.action).toLowerCase()} (DEMO)</button>}
    {["awaiting_confirmation","queued"].includes(d.job.status)&&<button type="button" className={btn} disabled={busy||!sameCompetition} onClick={()=>void perform(()=>mutate("cancel",d))}>Annulla operazione</button>}
    {["claimed","mutation_started","review_required"].includes(d.job.status)&&<button type="button" className={btn} disabled={busy||!sameCompetition} onClick={()=>{if(!lock.current&&window.confirm("Verificare e recuperare l’operazione DEMO interrotta?"))void perform(()=>mutate("recover",d));}}>Recupera operazione</button>}
    {d.job.status==="committed"&&d.job.action==="archive"&&<button type="button" className={primary} disabled={busy||!sameCompetition} onClick={()=>void perform(()=>prepare("restore",d.binding.playerIds,d.binding.competitionId))}>Prepara ripristino gruppo (DEMO)</button>}
    <button type="button" className={btn} disabled={busy} onClick={()=>void perform(()=>open(d.job.jobId))}>Aggiorna stato</button>
   </div>
  </div>}
 </section>;
}
