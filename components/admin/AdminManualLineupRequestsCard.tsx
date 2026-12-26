"use client";
import {useCallback,useEffect,useState} from "react";
import {auth} from "@/src/lib/firebase";
import {useAuth} from "@/src/hooks/useAuth";
type Row={matchId:string;seasonId:string;teamId:string;side:"home"|"away";team:string;opponent:string;competition:string;date:string;time:string;kickoff:number;status:string;phase:string|null;revision:string;canIssue:boolean;hasLink:boolean;why:string};
type Draft={revision:string;message:string;url:string;row:Row};
const labels:Record<string,string>={unsent:"Da inviare",waiting:"In attesa",received:"Ricevuta",expired:"Scaduta",cancelled:"Non programmata",blocked:"Da verificare"};
const styles:Record<string,string>={unsent:"bg-orange-100 text-orange-800",waiting:"bg-blue-100 text-blue-800",received:"bg-green-100 text-green-800",expired:"bg-red-100 text-red-800",cancelled:"bg-slate-100 text-slate-600",blocked:"bg-red-100 text-red-800"};
const btn="rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold disabled:opacity-40";
const key=(r:Row)=>r.matchId+"__"+r.teamId;
async function api(payload:Record<string,unknown>){
  const token=await auth.currentUser?.getIdToken();
  if(!token)throw Error("Accedi a Ludi Control.");
  const res=await fetch("/api/admin/manual-lineups",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:JSON.stringify(payload),cache:"no-store"});
  const data=await res.json();
  if(!res.ok)throw Error(data.error??"Operazione non riuscita.");
  return data;
}
export default function AdminManualLineupRequestsCard(){
  const {user}=useAuth();
  const [rows,setRows]=useState<Row[]>([]);
  const [enabled,setEnabled]=useState<boolean|null>(null);
  const [draft,setDraft]=useState<Draft|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [info,setInfo]=useState("");
  const [today,setToday]=useState("");
  const [showTomorrow,setShowTomorrow]=useState(false);
  const refresh=useCallback(async()=>{
    if(!user)return;
    try{const data=await api({action:"list"});setEnabled(data.enabled===true);setRows(data.rows??[]);setToday(new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Rome",year:"numeric",month:"2-digit",day:"2-digit"}).format(Date.now()));setError("");}
    catch(e){setError(e instanceof Error?e.message:"Registro non disponibile.");}
  },[user]);
  useEffect(()=>{
    // Defer initial request so this card does not block the rest of the dashboard.
    const first=window.setTimeout(()=>void refresh(),0);
    const timer=window.setInterval(()=>void refresh(),60000);
    function focus(){void refresh();}
    window.addEventListener("focus",focus);
    return()=>{window.clearTimeout(first);window.clearInterval(timer);window.removeEventListener("focus",focus);};
  },[refresh]);
  async function prepare(row:Row){
    if(busy||draft)return;
    if(row.hasLink&&!window.confirm("Generare un nuovo link? Il precedente non funzionerà più."))return;
    setBusy(true);setError("");setInfo("");
    try{const data=await api({action:"issue",matchId:row.matchId,teamId:row.teamId,side:row.side,revision:row.revision,replace:row.hasLink});setDraft({...data,row});await refresh();}
    catch(e){setError(e instanceof Error?e.message:"Preparazione non riuscita.");}
    finally{setBusy(false);}
  }
  async function confirm(){
    if(!draft||busy)return;
    setBusy(true);setError("");
    try{await api({action:"confirm",matchId:draft.row.matchId,teamId:draft.row.teamId,side:draft.row.side,revision:draft.revision});setDraft(null);setInfo("Invio registrato manualmente.");await refresh();}
    catch(e){setError(e instanceof Error?e.message:"Conferma non riuscita.");}
    finally{setBusy(false);}
  }
  const visible=rows.filter(r=>showTomorrow||r.date===today);
  return <section id="convocazioni" className="scroll-mt-32 rounded-2xl border border-slate-200 bg-white p-4 text-[#06142E]">
    <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-base font-black uppercase">Gestione convocazioni</h2><button className={btn} onClick={()=>void refresh()}>Aggiorna</button></div>
    {error&&<p role="alert" className="mt-2 text-sm text-red-800">{error}</p>}
    {info&&<p role="status" className="mt-2 text-sm text-green-800">{info}</p>}
    {enabled===null?<p className="mt-2 text-sm text-slate-500">Caricamento convocazioni…</p>:enabled===false?<p className="mt-2 text-sm text-slate-500">Invio manuale non ancora attivo.</p>:<>
      <div className="my-3 grid grid-cols-3 gap-2 text-center">{["unsent","waiting","received"].map(s=><div key={s} className="rounded-xl bg-slate-50 p-2"><div className="text-xl font-black">{visible.filter(r=>r.status===s).length}</div><div className="text-xs font-bold">{labels[s]}</div></div>)}</div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={showTomorrow} onChange={e=>setShowTomorrow(e.target.checked)}/> Mostra anche domani</label>
      {draft&&<div className="my-3 rounded-xl border border-blue-200 bg-blue-50 p-3">
        <p className="font-bold">{draft.row.team} · {draft.row.time}</p>
        <textarea readOnly value={draft.message} rows={8} className="mt-2 w-full rounded-lg border border-slate-200 bg-white p-2 text-sm"/>
        <div className="mt-2 flex flex-wrap gap-2">
          <a href={draft.url} target="_blank" rel="noopener noreferrer" className="rounded-xl bg-[#087D59] px-3 py-2 text-sm font-bold text-white">Apri WhatsApp</a>
          <button className={btn} onClick={async()=>{try{await navigator.clipboard.writeText(draft.message);setInfo("Messaggio copiato.");}catch{setError("Seleziona e copia il testo manualmente.");}}}>Copia testo</button>
          <button disabled={busy} className={btn} onClick={()=>void confirm()}>Segna come inviato</button>
          <button disabled={busy} className={btn} onClick={()=>{setDraft(null);setInfo("Link già generato. Per recuperarlo sarà necessario generarne uno nuovo.");}}>Chiudi</button>
        </div>
      </div>}
      {!visible.length&&<p className="py-3 text-sm text-slate-500">Nessuna partita pubblicata nel periodo.</p>}
      <div className="mt-3 space-y-3">{visible.map(r=><div key={key(r)} className="rounded-xl border border-slate-200 p-3">
        <div className="flex flex-wrap justify-between gap-1 text-xs font-bold text-slate-500"><span>{r.competition}</span><span>{r.date.split("-").reverse().join("/")} · {r.time}</span></div>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <div><p className="font-black">{r.team}</p><p className="text-xs text-slate-500">vs {r.opponent}</p><span className={"inline-block rounded-full px-2 py-1 text-xs font-bold "+(styles[r.status]??"bg-slate-100")}>{labels[r.status]??r.status}</span></div>
          <div className="flex flex-wrap gap-1">{r.canIssue&&<button disabled={busy||!!draft} className={btn} onClick={()=>void prepare(r)}>{r.status==="waiting"?"Sollecita":r.hasLink?"Nuovo link":r.status==="received"?"Link modifica":"Prepara invio"}</button>}{r.status==="received"&&<a href="#manual-lineups" className={btn}>Vedi formazione</a>}</div>
        </div>
        {r.why&&<p className="mt-1 text-xs text-red-800">{r.why}</p>}
      </div>)}</div>
    </>}
  </section>;
}
