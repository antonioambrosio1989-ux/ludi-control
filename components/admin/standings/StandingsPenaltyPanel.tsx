"use client";
import {useState} from "react";
import type {PenaltyAdminPreview,PenaltyAdminState} from "@/src/services/standings/PenaltyAdminContract";
import type {PenaltyCommand} from "@/src/services/standings/StandingsPenaltyRegistry";
import {requestPenaltyAdmin} from "@/src/services/standings/PenaltyAdminApi";
const field="w-full min-h-11 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-[#06142E]";
const button="rounded-xl bg-[#06142E] px-4 py-3 text-sm font-bold text-white disabled:opacity-40";
const small="text-xs text-slate-500";
const parse=(s:string)=>/^\d+$/.test(s)?Number(s):NaN;

export default function StandingsPenaltyPanel({seasonId,competitionId}:{seasonId:string;competitionId:string}){
 const scope={seasonId,competitionId};
 const [state,setState]=useState<PenaltyAdminState|null>(null);
 const [preview,setPreview]=useState<PenaltyAdminPreview|null>(null);
 const [pendingCommand,setPendingCommand]=useState<PenaltyCommand|null>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const [team,setTeam]=useState(""),[manual,setManual]=useState("0");
 const [last,setLast]=useState("0"),[points,setPoints]=useState("0"),[approval,setApproval]=useState("");
 const clearPreview=()=>{setPreview(null);setPendingCommand(null);setApproval("");};
 const load=async()=>{
  setBusy(true);setError("");setNotice("");clearPreview();setState(null);
  try{const r=await requestPenaltyAdmin({...scope,action:"inspect"});setState(r.state);setTeam("");setManual("0");}
  catch(e){setError(e instanceof Error?e.message:"Errore di lettura.");}finally{setBusy(false);}
 };
 const runPreview=async(command:PenaltyCommand)=>{
  setBusy(true);setError("");setNotice("");clearPreview();
  try{const r=await requestPenaltyAdmin({...scope,action:"preview",command});
   if(!r.preview)throw Error("Anteprima assente.");setState(r.state);setPreview(r.preview);setPendingCommand(command);}
  catch(e){setError(e instanceof Error?e.message:"Errore anteprima.");}finally{setBusy(false);}
 };
 const commit=async()=>{
  if(!state?.writable||!preview?.changed||!pendingCommand)return;
  setBusy(true);setError("");setNotice("");
  try{const r=await requestPenaltyAdmin({...scope,action:"commit",command:pendingCommand,token:preview.token,
    approval:pendingCommand.kind==="automatic"?approval:"CONFERMA"});setState(r.state);setTeam("");setManual("0");
    setNotice("Registro aggiornato. Revisione "+r.state.registry.revision+".");}
  catch(e){setError(e instanceof Error?e.message:"Salvataggio non verificato.");setState(null);}
  finally{clearPreview();setBusy(false);}
 };
 const name=(id:string)=>state?.teams.find(t=>t.teamId===id)?.name??id;
 const active=state?.teams.filter(t=>t.active)??[];
 const manualRows=state?.registry.policy.manual??[];
 const auto=state?.registry.policy.automatic;
 const validManual=Number.isSafeInteger(parse(manual))&&parse(manual)>=0&&parse(manual)<=1000&&active.some(t=>t.teamId===team);
 const n=parse(last),p=parse(points);
 const validAuto=Number.isSafeInteger(n)&&n>=0&&n<=5&&Number.isSafeInteger(p)&&p>=0&&p<=1000&&(n===0?p===0:p>0);

 return <section className="mt-4 grid min-w-0 gap-4 rounded-2xl border border-slate-200 bg-white p-4">
  <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-sm font-black uppercase text-[#06142E]">Penalizzazioni</h2>
   <button type="button" className={button} disabled={busy} onClick={()=>void load()}>{busy?"Verifica in corso…":state?"Aggiorna":"Apri registro"}</button></div>
  {error&&<p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
  {notice&&<p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</p>}
  {state&&<>
   <p className={small}>Revisione {state.registry.revision}{!state.writable?" · Modalità anteprima: salvataggio non ancora abilitato.":""}</p>
   <fieldset disabled={busy} className="grid gap-3 rounded-xl border border-slate-100 p-3">
    <legend className="px-1 text-sm font-bold">Penalizzazioni manuali</legend>
    <div className="grid gap-2 sm:grid-cols-2">
     <label className="grid gap-1 text-xs font-bold">Squadra<select className={field} value={team} onChange={e=>{
      const id=e.target.value;setTeam(id);setManual(String(manualRows.find(r=>r.teamId===id)?.points??0));clearPreview();}}>
      <option value="">Seleziona squadra</option>{active.map(t=><option key={t.teamId} value={t.teamId}>{t.name}</option>)}</select></label>
     <label className="grid gap-1 text-xs font-bold">Punti da sottrarre<input className={field} type="number" min={0} max={1000} step={1} value={manual} onChange={e=>{setManual(e.target.value);clearPreview();}}/></label>
    </div>
    <p className={small}>Il valore sostituisce il totale manuale precedente; zero revoca la penalizzazione.</p>
    <button type="button" className={button} disabled={!validManual||busy} onClick={()=>void runPreview({kind:"manual",expectedRevision:state.registry.revision,teamId:team,points:parse(manual)})}>Anteprima manuale</button>
    {manualRows.map(r=><p key={r.teamId} className="text-sm">{name(r.teamId)}: −{r.points} punti{active.some(t=>t.teamId===r.teamId)?"":" (non attiva)"}</p>)}
   </fieldset>
   <fieldset disabled={busy} className="grid gap-3 rounded-xl border border-slate-100 p-3">
    <legend className="px-1 text-sm font-bold">Punti di penalizzazione automatici</legend>
    {auto?<p className="text-sm font-semibold">Regola confermata e non modificabile: {auto.lastMatches===0?"nessuna penalizzazione automatica":`−${auto.pointsPerLoss} punti per ogni sconfitta a tavolino nelle ultime ${auto.lastMatches} partite effettive`}.</p>:<>
      <div className="grid gap-2 sm:grid-cols-2">
       <label className="grid gap-1 text-xs font-bold">Numero di giornate residue<select className={field} value={last} onChange={e=>{setLast(e.target.value);if(e.target.value==="0")setPoints("0");clearPreview();}}>{[0,1,2,3,4,5].map(x=><option key={x} value={x}>{x}</option>)}</select></label>
       <label className="grid gap-1 text-xs font-bold">Punti da sottrarre per sconfitta<input type="number" min={0} max={1000} step={1} disabled={last==="0"} className={field} value={points} onChange={e=>{setPoints(e.target.value);clearPreview();}}/></label>
      </div>
      <p className={small}>Valore retroattivo per la stagione selezionata. Dopo la conferma la regola è bloccata, anche con zero giornate.</p>
      <button type="button" className={button} disabled={!validAuto||busy} onClick={()=>void runPreview({kind:"automatic",expectedRevision:state.registry.revision,lastMatches:n,pointsPerLoss:p,confirmation:"CONFERMA REGOLA"})}>Anteprima regola automatica</button>
    </>}
   </fieldset>
   {state.deductions.length>0&&<div className="grid gap-1 text-sm"><h3 className="font-bold">Penalizzazioni effettive attuali</h3>{state.deductions.map(r=><p key={r.teamId}>{name(r.teamId)}: −{r.points}</p>)}</div>}
   {preview&&pendingCommand&&<section className="grid gap-3 rounded-xl border border-amber-300 bg-amber-50 p-3">
    <h3 className="text-sm font-bold">Anteprima · revisione {preview.next.revision}</h3>
    {!preview.changed&&<p className="text-sm">Nessuna variazione.</p>}
    <div className="grid gap-1 text-sm">
     {[...new Set([...state.deductions,...preview.deductions].map(r=>r.teamId))].map(id=><p key={id}>{name(id)}: −{state.deductions.find(r=>r.teamId===id)?.points??0} → −{preview.deductions.find(r=>r.teamId===id)?.points??0} punti</p>)}
     {preview.deductions.length===0&&<p>Nessuna penalizzazione effettiva nella nuova configurazione.</p>}
    </div>
    {preview.evaluations.some(e=>e.points>0)&&<details className="text-sm"><summary className="cursor-pointer font-bold">Sconfitte a tavolino penalizzate</summary>{preview.evaluations.filter(e=>e.points>0).map(e=><p key={e.matchId} className="mt-1 break-all">{name(e.loserTeamId)} · {e.remainingIncludingMatch} gare residue · −{e.points} punti · {e.matchId}</p>)}</details>}
    {pendingCommand.kind==="automatic"&&<label className="grid gap-1 text-xs font-bold">Digita CONFERMA REGOLA per la conferma irreversibile<input className={field} value={approval} disabled={busy||!state.writable} onChange={e=>setApproval(e.target.value)}/></label>}
    <div className="flex flex-wrap gap-2"><button type="button" className={button} disabled={busy||!state.writable||!preview.changed||(pendingCommand.kind==="automatic"&&approval!=="CONFERMA REGOLA")} onClick={()=>void commit()}>Conferma e salva</button>
    <button type="button" className="rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-bold" disabled={busy} onClick={clearPreview}>Annulla</button></div>
   </section>}
  </>}
 </section>;
}
