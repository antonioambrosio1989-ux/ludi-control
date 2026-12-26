"use client";
import {useEffect,useState} from "react";
import {auth} from "@/src/lib/firebase";
import type {IndividualInspection} from "@/src/services/player/IndividualDeletionInspection";
const button="rounded-xl border border-[#06142E]/15 px-3 py-2 text-xs font-bold disabled:opacity-40";
const date=(d:string)=>/^\d{4}-\d{2}-\d{2}$/.test(d)?d.split("-").reverse().join("/"):d||"—";
async function getData<T>(params:Record<string,string>,signal:AbortSignal):Promise<T>{
 const token=await auth.currentUser?.getIdToken();
 if(!token)throw Error("Sessione non disponibile.");
 const response=await fetch("/api/admin/player-individual-deletion?"+new URLSearchParams(params),{headers:{Authorization:"Bearer "+token},cache:"no-store",signal});
 if(!response.ok)throw Error("Lettura non riuscita ("+response.status+").");
 return response.json() as Promise<T>;
}
export function IndividualDeletionInspectionPanel({competitionId,playerId,onClose}:{competitionId:string;playerId:string;onClose:()=>void}){
 const [report,setReport]=useState<(IndividualInspection&{executionEnabled?:boolean})|null>(null);
 const [error,setError]=useState("");
 const [details,setDetails]=useState(false);
 useEffect(()=>{
   const c=new AbortController();
   getData<IndividualInspection&{executionEnabled?:boolean}>({competitionId,playerId,mode:"inspect"},c.signal).then(r=>{if(!c.signal.aborted)setReport(r)}).catch(e=>{if(!c.signal.aborted)setError(String(e.message))});
   return()=>c.abort();
 },[competitionId,playerId]);
 return <section className="space-y-3 rounded-xl border border-[#06142E]/15 bg-white p-4">
  <div className="flex items-center justify-between gap-2"><h3 className="font-black">Eliminazione individuale</h3><button type="button" className={button} onClick={onClose}>Chiudi</button></div>
  {!report&&!error&&<p role="status">Lettura carriera…</p>}
  {error&&<p role="alert" className="text-sm text-red-700">{error}</p>}
  {report&&<>
    <p className="font-bold">Vuoi eliminare {report.name} dal database?</p>
    {report.protections.map((p,i)=><p key={i} className="rounded-lg bg-red-50 p-2 text-sm text-red-800">{p}</p>)}
    {!report.executionEnabled&&<p className="text-xs text-amber-800">Anteprima in sola lettura. Eliminazione non ancora attiva.</p>}
    <div className="flex flex-wrap gap-2"><button type="button" className={button} aria-expanded={details} onClick={()=>setDetails(v=>!v)}>{details?"Nascondi carriera":"Ispeziona"}</button>{!report.executionEnabled&&<button type="button" disabled className={button+" text-red-700"}>Elimina</button>}</div>
    {report.executionEnabled&&<IndividualAction key={competitionId+":"+playerId} competitionId={competitionId} playerId={playerId} />}
    {details&&<div className="space-y-3 text-xs">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {Object.entries({"Presenze nei tabellini":report.publishedReportAppearances,Gol:report.goals,Assist:report.assists,Gialli:report.yellowCards,Rossi:report.redCards}).map(([label,n])=><div key={label} className="rounded-lg bg-slate-100 p-2"><strong className="block text-lg">{n}</strong>{label}</div>)}
      </div>
      <h4 className="font-black">Rose e squadre</h4>
      {report.memberships.length===0?<p>Nessun tesseramento rilevato nelle fonti consultate.</p>:report.memberships.map((m,i)=><p key={i}>{m.seasonName} · {m.teamName} · {m.phase==="finalStage"?"Finali":"Regular season"} · {m.status}</p>)}
      <h4 className="font-black">Tabellini pubblicati</h4>
      {report.matches.length===0?<p>Nessuna presenza rilevata nei tabellini consultati.</p>:report.matches.map(m=><div key={m.phase+":"+m.matchId} className="rounded-lg bg-slate-50 p-2"><p className="font-bold">{date(m.date)} · {m.homeTeam} – {m.awayTeam}</p><p>Voto {m.vote??"SV"} · Gol {m.goals} · Assist {m.assists} · Gialli {m.yellowCards} · Rossi {m.redCards}{m.mvp?" · MOTM":""}</p></div>)}
      <h4 className="font-black">Archivio storico importato</h4>
      {report.historical.length===0?<p>Nessun dato storico importato rilevato.</p>:report.historical.map(h=><p key={h.seasonId}>{h.seasonName} · Presenze {h.count} · Gol {h.goals} · Assist {h.assists}</p>)}
      <p className="text-slate-600">Archivio e tabellini non vengono sommati: potrebbero sovrapporsi. L’assenza di riferimenti non certifica l’assenza di storicità o premi.</p>
      {report.reviewReasons.length>0&&<details><summary>Riferimenti da verificare ({report.reviewReasons.length})</summary><ul className="break-all">{report.reviewReasons.map(r=><li key={r}>{r}</li>)}</ul></details>}
    </div>}
  </>}
 </section>;
}
type Archive={archiveId:string;playerName:string;seasonId:string|null;classification:string;archiveStatus:string;createdAtMs:number;documentCount:number};
export function IndividualDeletionArchiveRegister({competitionId}:{competitionId:string}){
 const [open,setOpen]=useState(false),[archives,setArchives]=useState<Archive[]|null>(null),[error,setError]=useState(""),[enabled,setEnabled]=useState(false);
 useEffect(()=>{
   if(!open)return;
   const c=new AbortController();
   getData<{archives:Archive[];executionEnabled?:boolean}>({competitionId,mode:"archive"},c.signal).then(r=>{if(!c.signal.aborted){setArchives(r.archives);setEnabled(r.executionEnabled===true)}}).catch(e=>{if(!c.signal.aborted)setError(String(e.message))});
   return()=>c.abort();
 },[competitionId,open]);
 return <section className="ludi-card mb-4 space-y-3 p-4"><div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-black">Registro di archiviazione</h3><button type="button" className={button} aria-expanded={open} onClick={()=>{setArchives(null);setError("");setOpen(v=>!v)}}>{open?"Chiudi":"Apri registro"}</button></div>
 {open&&<><p className="text-xs text-slate-600">Nuovo registro individuale. I registri precedenti rimangono separati.</p>{error?<p role="alert" className="text-red-700">{error}</p>:archives===null?<p role="status">Caricamento…</p>:archives.length===0?<p>Nessuna archiviazione individuale presente.</p>:archives.map(a=><div key={a.archiveId} className="rounded-lg bg-slate-50 p-3 text-sm"><strong>{a.playerName}</strong><p>{a.classification} · {a.archiveStatus==="RESTORED"?"Ripristinato":"Archiviato"} · {a.documentCount} documenti</p><p>{new Date(a.createdAtMs).toLocaleDateString("it-IT",{timeZone:"Europe/Rome"})}</p>{enabled&&a.archiveStatus==="ARCHIVED"&&<IndividualAction competitionId={competitionId} archiveId={a.archiveId}/>}</div>)}</>}
 </section>;
}

type LegacyArchive={batchId:string;names:string[];status:string;createdAtMs:number;documentCount:number};
export function LegacyDeletionArchiveRegister({competitionId}:{competitionId:string}){
 const [open,setOpen]=useState(false),[archives,setArchives]=useState<LegacyArchive[]|null>(null),[error,setError]=useState("");
 useEffect(()=>{
   if(!open)return;
   const c=new AbortController();
   getData<{archives:LegacyArchive[]}>({competitionId,mode:"legacy-archive"},c.signal).then(r=>{if(!c.signal.aborted)setArchives(r.archives)}).catch(e=>{if(!c.signal.aborted)setError(String(e.message))});
   return()=>c.abort();
 },[competitionId,open]);
 return <section className="ludi-card mb-4 space-y-3 p-4"><div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-black">Archivio precedente</h3><button type="button" className={button} aria-expanded={open} onClick={()=>{setArchives(null);setError("");setOpen(v=>!v)}}>{open?"Chiudi":"Apri registro"}</button></div>
 {open&&<><p className="text-xs text-slate-600">Archiviazioni precedenti · sola lettura.</p>{error?<p role="alert" className="text-red-700">{error}</p>:archives===null?<p role="status">Caricamento…</p>:archives.length===0?<p>Nessuna archiviazione precedente.</p>:archives.map(a=><div key={a.batchId} className="rounded-lg bg-slate-50 p-3 text-sm"><strong>{a.names.join(", ")}</strong><p>{a.status==="restored"?"Ripristinato":"Archiviato"} · {a.documentCount} documenti</p><p>{new Date(a.createdAtMs).toLocaleDateString("it-IT",{timeZone:"Europe/Rome"})}</p></div>)}</>}
 </section>;
}

type Prepared={status:"PREPARED";ticket:string;expiresAtMs:number;classification?:string;documentCount?:number;playerName?:string};
function IndividualAction({competitionId,playerId,archiveId}:{competitionId:string;playerId?:string;archiveId?:string}){
 const [mode,setMode]=useState("season"),[plan,setPlan]=useState<Prepared|null>(null),[word,setWord]=useState(""),[busy,setBusy]=useState(false),[message,setMessage]=useState(""),[finished,setFinished]=useState(false);
 const expected=archiveId?"RIPRISTINA":"ELIMINA";
 async function submit(execute:boolean){
  if(busy||finished)return;
  setBusy(true);setMessage("");
  if(!execute){setPlan(null);setWord("");}
  try{
   const token=await auth.currentUser?.getIdToken();if(!token)throw Error("Sessione non disponibile");
   const body=execute?{kind:"execute",ticket:plan?.ticket,confirmation:word}:archiveId?{kind:"restore",competitionId,archiveId}:{kind:"delete",competitionId,playerId,mode};
   const res=await fetch("/api/admin/player-individual-deletion",{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify(body),cache:"no-store"});
   const r=await res.json();
   if(!res.ok)throw Error("Operazione non verificabile");
   if(execute){
    setPlan(null);setWord("");
    if(r.status==="COMMITTED"){setFinished(true);setMessage("Operazione completata. Aggiorna la pagina.");}
    else if(r.status==="UNKNOWN"){setFinished(true);setMessage("Esito da verificare manualmente. Non ripetere l’operazione.");}
    else setMessage("Piano non più valido o protezione attiva. Nessuna conferma accettata.");
   }else if(r.status==="PREPARED"){setPlan(r);setWord("");}
   else setMessage("Non è stato possibile verificare un piano sicuro.");
  }catch{setPlan(null);if(execute){setFinished(true);setMessage("Esito non verificabile. Non ripetere l’operazione.");}else setMessage("Anteprima non disponibile.");}
  finally{setBusy(false);}
 }
 return <div className="space-y-2 rounded-lg border p-3">
 {!archiveId&&<label className="block text-xs">Ambito<select className="ml-2 rounded border p-2" value={mode} disabled={busy||finished} onChange={e=>{setMode(e.target.value);setPlan(null);setWord("");}}><option value="season">Stagione corrente</option><option value="definitive">Intera competizione</option></select></label>}
 <button type="button" disabled={busy||finished} className={button} onClick={()=>void submit(false)}>{busy?"Verifica in corso…":archiveId?"Prepara ripristino":"Prepara eliminazione"}</button>
 {plan&&<div className="space-y-2">
 <p className="text-sm">{plan.classification?plan.classification+" · "+plan.documentCount+" documenti · "+plan.playerName:"Ripristino dell’archivio selezionato"}</p>
 <p className="text-xs">Conferma entro {new Date(plan.expiresAtMs).toLocaleTimeString("it-IT",{timeZone:"Europe/Rome"})}. Il piano verrà verificato nuovamente.</p>
 <label className="block text-sm">Digita {expected}<input className="ml-2 rounded border p-2" value={word} disabled={busy} onChange={e=>setWord(e.target.value)} autoComplete="off"/></label>
 <button type="button" className={button+" text-red-700"} disabled={busy||finished||word!==expected} onClick={()=>void submit(true)}>{archiveId?"Ripristina":"Elimina"}</button>
 </div>}
 {message&&<p role="status" className="text-sm">{message}</p>}
 </div>;
}
