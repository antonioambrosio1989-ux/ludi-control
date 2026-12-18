import {useEffect,useRef,useState} from "react";
import {createRoot} from "react-dom/client";
import PlayerResidualCleanupPanel from "../../components/admin/players/PlayerResidualCleanupPanel";
import {auth} from "./auth";
import "./style.css";
type Batch={batchId:string;playerIds:string[];status:"completed"|"restored"};
async function call(body?:object):Promise<{demoOnly:true;batches:Batch[]}>{
 const token=await auth.currentUser.getIdToken();
 const response=await fetch("/api/admin/player-cleanup-e17-demo",{method:body?"POST":"GET",cache:"no-store",
  headers:{Authorization:"Bearer "+token,...(body?{"Content-Type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{})});
 if(!response.ok)throw Error("Operazione DEMO non confermata. Aggiorna il registro prima di riprovare.");
 const value=await response.json();
 if(value.demoOnly!==true||!Array.isArray(value.batches)||!value.batches.every((b:Batch)=>/^batch-[a-f0-9]{64}$/.test(b.batchId)&&
  ["completed","restored"].includes(b.status)&&Array.isArray(b.playerIds)&&b.playerIds.every(id=>/^cleanup-e4-fixture-/.test(id))))throw Error("Registro demo non valido.");
 return value;
}
function App(){
 const [revision,setRevision]=useState(0),[batches,setBatches]=useState<Batch[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState("");
 const lock=useRef(false);
 useEffect(()=>{let mounted=true;call().then(r=>{if(mounted)setBatches(r.batches);}).catch(e=>{if(mounted)setError(e.message);});return()=>{mounted=false;};},[]);
 async function perform(body?:object){
  if(lock.current)throw Error("Operazione in corso.");
  lock.current=true;setBusy(true);setError("");
  try{const r=await call(body);setBatches(r.batches);if(body)setRevision(v=>v+1);}
  catch(e){setError(e instanceof Error?e.message:"Errore DEMO");throw e;}
  finally{lock.current=false;setBusy(false);}
 }
 return <main><header><h1>Ludi Control · Collaudo E17</h1><p>EMULATORE LOCALE — SOLO PROFILI SINTETICI. Nessuna autorizzazione alla produzione.</p></header>
  <fieldset disabled={busy}><PlayerResidualCleanupPanel key={revision} competitionId="league-one" onDemoArchive={ids=>perform({action:"archive",playerIds:ids})}/></fieldset>
  <section aria-label="Registro archiviazioni demo"><h2>Registro archiviazioni demo</h2>
   <button disabled={busy} onClick={()=>void perform().catch(()=>{})}>Aggiorna registro</button>
   {error&&<p role="alert">{error}</p>}
   {batches.length===0&&<p>Nessuna archiviazione demo.</p>}
   {batches.map(b=><article key={b.batchId}><p>{b.playerIds.length} profili · {b.status==="completed"?"Archiviazione DEMO completata":"Ripristino DEMO completato"}</p>
    <p>{b.playerIds.join(", ")}</p>
    {b.status==="completed"&&<button disabled={busy} onClick={()=>{if(window.confirm("Ripristinare l'intero gruppo sintetico?"))void perform({action:"restore",batchId:b.batchId}).catch(()=>{});}}>Ripristina gruppo (DEMO)</button>}
   </article>)}
  </section></main>;
}
createRoot(document.getElementById("root")!).render(<App/>);
