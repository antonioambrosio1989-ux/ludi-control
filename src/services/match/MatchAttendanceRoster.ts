import {createTemporaryLineupGuestId,parseTemporaryLineupGuestId,parseTemporaryGoalkeeperId,isTemporaryMatchPlayerId,isArchivedMatchPlayerId} from "./TemporaryMatchPlayer";
import type {SeasonPlayer} from "../../types/SeasonPlayer";
import type {MatchWizardData} from "../../types/MatchWizardData";
type Profile={id:string;firstName?:string;lastName?:string;competitionId?:string};
type Entry=Pick<SeasonPlayer,"playerId"|"seasonId"|"teamId"|"role"|"status"|"shirtNumber">;
export type AttendancePlayer={id:string;name:string;role:SeasonPlayer["role"];shirtNumber?:number;temporary?:boolean;historical?:boolean};
const name=(p:Profile|undefined)=>p&&typeof p.firstName==="string"&&typeof p.lastName==="string"&&p.firstName.trim()&&p.lastName.trim()?`${p.firstName.trim()} ${p.lastName.trim()}`:"";
const roles=new Set(["Portiere","Difensore","Attaccante"]);
const validId=(x:string)=>/^[A-Za-z0-9_-]{1,128}$/.test(x);
export function deduplicateAttendanceEntries<T extends Entry>(entries:readonly T[]):T[]{
 const byId=new Map<string,T>();
 for(const e of entries){
  const key=JSON.stringify([e.seasonId,e.teamId,e.playerId]);
  const current=byId.get(key);
  if(!current||current.status!=="active"&&e.status==="active")byId.set(key,e);
 }
 return [...byId.values()];
}
export function classifyAttendanceRoster(rows:readonly Entry[],profiles:readonly Profile[],present:readonly string[],seasonId:string,teamId:string,competitionId?:string){
 const byId=new Map(profiles.filter(p=>!competitionId||p.competitionId===competitionId).map(p=>[p.id,p]));
 const current=new Map<string,AttendancePlayer>(), historical=new Map<string,AttendancePlayer>();
 const known=rows.filter(r=>r.seasonId===seasonId&&String(r.teamId)===teamId&&roles.has(r.role)&&!isTemporaryMatchPlayerId(r.playerId));
 for(const r of known){
   const n=name(byId.get(r.playerId));
   if(!n||/^giocatore(?: senza nome)?$/i.test(n.trim())||!validId(r.playerId))continue;
   const player={id:r.playerId,name:n,role:r.role,shirtNumber:r.shirtNumber};
   if(r.status==="active")current.set(r.playerId,player);
   else if(present.includes(r.playerId))historical.set(r.playerId,{...player,historical:true});
 }
 for(const id of current.keys())historical.delete(id);
 const temporary:AttendancePlayer[]=[], unresolved:string[]=[];
 for(const id of new Set(present)){
   if(current.has(id)||historical.has(id))continue;
   const guest=parseTemporaryGoalkeeperId(id)??parseTemporaryLineupGuestId(id);
   if(guest&&guest.teamId===teamId)temporary.push({id,name:guest.name,role:guest.role,temporary:true});
   else unresolved.push(id);
 }
 return {current:[...current.values()],historical:[...historical.values()],temporary,unresolved};
}
export function createManualTemporaryPlayer(teamId:string,matchId:string,firstName:string,lastName:string,role:"Difensore"|"Attaccante",nonce:string){
 const first=firstName.trim().replace(/\s+/g," "),last=lastName.trim().replace(/\s+/g," ");
 if(!validId(teamId)||!validId(matchId)||!validId(nonce)||!first||!last||first.length>60||last.length>60||/[\u0000-\u001f\u007f]/.test(first+last)||!(role==="Difensore"||role==="Attaccante"))throw Error("Inserisci nome, cognome e ruolo validi.");
 return createTemporaryLineupGuestId({teamId,guestId:"manual-"+matchId+"-"+nonce,name:first+" "+last,role});
}
export function filteredPrefill(ids:readonly string[],rows:readonly Entry[],profiles:readonly Profile[],seasonId:string,teamId:string,competitionId:string){
 const roster=classifyAttendanceRoster(rows,profiles,[],seasonId,teamId,competitionId);
 const allowed=new Set(roster.current.map(p=>p.id));
 return [...new Set(ids.filter(id=>allowed.has(id)||(parseTemporaryLineupGuestId(id)?.teamId===teamId&&!isArchivedMatchPlayerId(id))))];
}
/** Explicit substitution within one report, never a global merge or a roster insertion. */
export function replaceTemporaryAttendance(data:MatchWizardData,side:"home"|"away",teamId:string,oldId:string,target:AttendancePlayer):MatchWizardData{
 const guest=parseTemporaryGoalkeeperId(oldId)??parseTemporaryLineupGuestId(oldId);
 if(!guest||guest.teamId!==teamId||isArchivedMatchPlayerId(oldId)||guest.role!==target.role||target.temporary||target.historical||!validId(target.id))throw Error("Sostituzione non valida.");
 const mine=side==="home"?"homePresentPlayerIds":"awayPresentPlayerIds";
 const other=side==="home"?"awayPresentPlayerIds":"homePresentPlayerIds";
 if(data[mine].filter(x=>x===oldId).length!==1||data[other].includes(oldId))throw Error("Presenza provvisoria incoerente.");
 const contains=(v:unknown,id:string):boolean=>v===id||(Array.isArray(v)?v.some(x=>contains(x,id)):!!v&&typeof v==="object"&&Object.entries(v).some(([k,x])=>k===id||contains(x,id)));
 if(contains(data,target.id))throw Error("Il giocatore è già presente o ha riferimenti nel tabellino.");
 const perf=data.performances[oldId];
 if(perf&&(perf.playerId!==oldId||String(perf.teamId)!==teamId))throw Error("Prestazione incoerente.");
 const performances={...data.performances};
 if(perf){delete performances[oldId];performances[target.id]={...perf,playerId:target.id};}
 const goals=data.goals.map(g=>{
   if(g.scorerPlayerId===oldId&&String(g.teamId)!==teamId&&g.type!=="ownGoal"||g.assistPlayerId===oldId&&String(g.teamId)!==teamId)throw Error("Evento gol incoerente.");
   return {...g,...(g.scorerPlayerId===oldId?{scorerPlayerId:target.id}:{}),...(g.assistPlayerId===oldId?{assistPlayerId:target.id}:{})};
 });
 const after={...data,[mine]:data[mine].map(id=>id===oldId?target.id:id),performances,goals,...(data.mvpPlayerId===oldId?{mvpPlayerId:target.id}:{})};
 if(contains(after,oldId))throw Error("Riferimento non gestito nel tabellino.");
 return after;
}
