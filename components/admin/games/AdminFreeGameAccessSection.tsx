"use client";
import {useEffect,useState} from "react";
import {useAuth} from "@/src/hooks/useAuth";
import type {GamesGame} from "@/src/types/GamesGame";
type Config={priceCents:number;accessEditionId:string|null;accessEndsAt:string|null;carnetCredits:number;isCarnet:boolean};
type Code={createdAt:string|null;id:string;status:string;accessEditionId:string;gamesSeasonId:string;carnetCredits:number|null;redeemedByUserId:string|null;redeemedAt:string|null};
export default function AdminFreeGameAccessSection({games,seasonId,seasonEndsAt}:{games:GamesGame[];seasonId:string|null;seasonEndsAt:string|null}) {
 const {user}=useAuth();const [selected,setSelected]=useState("");const [config,setConfig]=useState<Config|null>(null);const [codes,setCodes]=useState<Code[]>([]);const [price,setPrice]=useState("");const [end,setEnd]=useState("");const [credits,setCredits]=useState("10");const [newEdition,setNewEdition]=useState(false);const [busy,setBusy]=useState(false);const [error,setError]=useState("");const [generated,setGenerated]=useState("");const [limited,setLimited]=useState(false);
 const [now,setNow]=useState(()=>Date.now());
 useEffect(()=>{
   const timer=window.setInterval(()=>setNow(Date.now()),1000);
   return ()=>window.clearInterval(timer);
 },[]);
 const endMs=end?Date.parse(end+":00Z"):NaN;
 const priceCents=Math.round(Number(price)*100);
 const validEnd=Number.isFinite(endMs)&&endMs>now&&endMs<=now+5*366*86400000;
 const validPrice=!!config&&price.trim()!==""&&Number.isSafeInteger(priceCents)&&priceCents>=0&&priceCents<=100000;
 const validCredits=!config?.isCarnet||(Number.isSafeInteger(Number(credits))&&Number(credits)>=1&&Number(credits)<=1000);
 const canSave=!!seasonId&&!!config&&!busy&&validEnd&&validPrice&&validCredits;
 const savedEnd=config?.accessEndsAt?Date.parse(config.accessEndsAt):NaN;
 const canGenerate=!!seasonId&&!!config?.accessEditionId&&!busy&&savedEnd>now&&!newEdition;
 const endpoint="/api/admin/games/access-codes";
 async function request(url:string,body?:object){if(!user)throw new Error("Accesso richiesto.");const response=await fetch(url,{method:body?"POST":"GET",headers:{Authorization:`Bearer ${await user.getIdToken()}`,"Content-Type":"application/json"},...(body?{body:JSON.stringify(body)}:{}),cache:"no-store"});const result=await response.json();if(!response.ok)throw new Error(result.error||"Operazione non disponibile.");return result;}
 async function load(id:string){const result=await request(`${endpoint}?gameId=${encodeURIComponent(id)}`);const g:Config=result.game;setConfig(g);setPrice((g.priceCents/100).toFixed(2));setEnd(g.accessEndsAt?new Date(g.accessEndsAt).toISOString().slice(0,16):seasonEndsAt?new Date(seasonEndsAt).toISOString().slice(0,16):"");setCredits(String(g.carnetCredits||10));setNewEdition(false);setCodes(result.codes);setLimited(result.limited);}
 async function select(id:string){setSelected(id);setConfig(null);setCodes([]);setGenerated("");setError("");if(!id)return;setBusy(true);try{await load(id);}catch(e){setError(e instanceof Error?e.message:"Errore");}finally{setBusy(false);}}
 async function act(action:string,codeId?:string){if(!config||!seasonId||busy)return;
 const actionNow=Date.now();
 if(action==="configure"&&!(Number.isFinite(endMs)&&endMs>actionNow&&endMs<=actionNow+5*366*86400000)){setError("Inserisci una data di fine edizione futura (UTC).");return;}
 if(action==="generate"&&!(savedEnd>actionNow)){setError("L’edizione non è più valida.");return;}
 setBusy(true);setError("");setGenerated("");try{const body={action,gameId:selected,gamesSeasonId:seasonId,expectedEditionId:config.accessEditionId,...(action==="configure"?{priceCents:Math.round(Number(price)*100),accessEndsAt:end?new Date(end+":00Z").toISOString():null,carnetCredits:Number(credits),newEdition}:{}),...(codeId?{codeId}:{})};const result=await request(endpoint,body);if(result.code)setGenerated(result.code);await load(selected);}catch(e){setError(e instanceof Error?e.message:"Errore");}finally{setBusy(false);}}
 return <section className="space-y-4 rounded-2xl bg-white p-4 text-[#06142E]">
 <h2 className="text-xl font-black uppercase">Accessi individuali Games</h2><p className="text-sm">Checkout online disabilitato. Codici esclusivamente gratuiti, monouso e specifici per edizione.</p>
 <label className="block">Gioco<select className="mt-1 w-full rounded-lg border p-2" value={selected} disabled={busy||!seasonId} onChange={e=>void select(e.target.value)}><option value="">Seleziona gioco</option>{games.map(g=><option key={g.id} value={g.id}>{g.name}</option>)}</select></label>
 {!seasonId?<p>Nessuna stagione Games attiva.</p>:null}{error?<p role="alert" className="text-red-700">{error}</p>:null}
 {config?<><div className="space-y-3 rounded-xl border p-3"><p>Edizione: {config.accessEditionId||"Non configurata"}</p>
 <label className="block">{config.isCarnet?"Prezzo indicativo carnet (€)":"Prezzo di catalogo (€)"}<input type="number" min="0" max="1000" step="0.01" disabled={busy} value={price} onChange={e=>setPrice(e.target.value)} className="block w-full rounded border p-2"/></label>
 {config.isCarnet?<p className="text-xs text-[#06142E]/60">Solo valore indicativo dell’intero carnet. Nessun acquisto disponibile; i codici e le giocate restano gratuiti.</p>:null}
 <label className="block">Fine edizione (UTC)<input type="datetime-local" disabled={busy} value={end} onChange={e=>setEnd(e.target.value)} className="block w-full rounded border p-2"/></label>
 {config.isCarnet?<label className="block">Giocate per codice gratuito<input type="number" min="1" max="1000" value={credits} onChange={e=>setCredits(e.target.value)} disabled={busy} className="block w-full rounded border p-2"/></label>:null}
 {config.accessEditionId?<label className="flex gap-2"><input type="checkbox" checked={newEdition} onChange={e=>setNewEdition(e.target.checked)} disabled={busy}/>Nuova edizione (invalida gli accessi precedenti)</label>:null}
 {!validEnd?<p className="text-sm text-amber-800">Inserisci una data di fine edizione futura (UTC).</p>:null}
 {!validPrice?<p className="text-sm text-amber-800">Inserisci un prezzo valido tra 0 e 1000 euro.</p>:null}
 {!validCredits?<p className="text-sm text-amber-800">Inserisci un numero intero di giocate tra 1 e 1000.</p>:null}
 <button className="rounded-lg bg-[#06142E] p-3 font-bold text-white disabled:opacity-50" disabled={!canSave} onClick={()=>{if(!newEdition||window.confirm("Creare una nuova edizione e invalidare gli accessi precedenti?"))void act("configure");}}>SALVA CONFIGURAZIONE</button></div>
 {!canGenerate&&!busy?<p className="text-sm text-amber-800">Salva una configurazione valida per questa edizione prima di generare codici gratuiti.</p>:null}
 <button className="rounded-lg bg-[#06142E] p-3 font-bold text-white disabled:opacity-50" disabled={!canGenerate} onClick={()=>void act("generate")}>GENERA CODICE GRATUITO</button>
 {generated?<div className="break-all rounded-lg border p-3"><p>Codice mostrato una sola volta:</p><strong>{generated}</strong><button className="ml-2 underline" onClick={()=>void navigator.clipboard.writeText(generated)}>Copia</button></div>:null}
 <details className="space-y-3 rounded-xl border p-3"><summary className="cursor-pointer font-bold">Storico codici e riscatti ({codes.length})</summary><p className="text-xs text-[#06142E]/60">Per sicurezza i codici in chiaro sono visibili soltanto alla generazione.</p>{codes.length===0?<p className="text-sm">Nessun codice generato per questo gioco.</p>:null}{limited?<p>Mostrati al massimo 200 codici; elenco non completo.</p>:null}
 {codes.map(c=><div key={c.id} className="rounded-lg border p-3 text-sm"><p>{c.status} · {c.gamesSeasonId}</p><p>Riferimento: {c.id.slice(0,12)}</p><p>Generato: {c.createdAt?new Date(c.createdAt).toLocaleString("it-IT"):"—"}</p><p className="break-all">Edizione: {c.accessEditionId}</p>{c.carnetCredits!==null?<p>Giocate: {c.carnetCredits}</p>:null}{c.redeemedByUserId?<p className="break-all">Riscattato da: {c.redeemedByUserId} · {c.redeemedAt}</p>:null}{c.status==="available"&&c.gamesSeasonId===seasonId?<button disabled={busy} className="text-red-700 underline" onClick={()=>{if(window.confirm("Revocare definitivamente il codice?"))void act("revoke",c.id);}}>Revoca</button>:null}</div>)}</details>
 </>:null}</section>;
}
