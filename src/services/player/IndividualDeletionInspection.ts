/** Administrative inspection only. Never supply its output as deletion evidence. */
import {buildPlayerCleanupAudit,E2_COLLECTIONS,type AuditInventory} from "./PlayerCleanupReadModel";
type Obj=Record<string,unknown>;
const txt=(x:unknown)=>typeof x==="string"?x:"";
const obj=(x:unknown):Obj=>x&&typeof x==="object"&&!Array.isArray(x)?x as Obj:{};
export const INSPECTION_COLLECTIONS=["players","seasons","teams","seasonPlayers","finalStagePlayers","matches","finalStageMatches","matchReports","finalStageMatchReports","historicalPlayerSeasonStats","hallOfFame"] as const;
export type TeamCheck={seasonId:string;teamId:string;active:boolean};
export function buildIndividualInspection(input:AuditInventory,competitionId:string,playerId:string,teamChecks:readonly TeamCheck[]){
 for(const c of INSPECTION_COLLECTIONS) if(!Array.isArray(input[c]))throw Error("INSPECTION_INCOMPLETE");
 const player=input.players.find(r=>r.id===playerId&&r.data.competitionId===competitionId);
 if(!player)throw Error("PLAYER_NOT_FOUND");
 const seasons=input.seasons.filter(r=>r.data.competitionId===competitionId);
 const seasonIds=new Set(seasons.map(r=>r.id));
 const inv:AuditInventory=Object.fromEntries(E2_COLLECTIONS.map(c=>[c,[]]));
 inv.reportVersions=[];
 inv.players=[player]; inv.seasons=seasons; inv.teams=input.teams;
 for(const c of ["seasonPlayers","finalStagePlayers","historicalPlayerSeasonStats"]){
   inv[c]=input[c].filter(r=>r.data.playerId===playerId&&seasonIds.has(txt(r.data.seasonId))&&(!r.data.competitionId||r.data.competitionId===competitionId));
 }
 for(const [mc,rc] of [["matches","matchReports"],["finalStageMatches","finalStageMatchReports"]]){
   inv[mc]=input[mc].filter(r=>seasonIds.has(txt(r.data.seasonId))&&(!r.data.competitionId||r.data.competitionId===competitionId));
   const matches=new Map(inv[mc].map(r=>[r.id,r.data]));
   inv[rc]=input[rc].filter(r=>{
     const m=matches.get(txt(r.data.matchId)||txt(obj(r.data.data).matchId));
     return !!m&&(!r.data.seasonId||r.data.seasonId===m.seasonId)&&(!r.data.competitionId||r.data.competitionId===competitionId);
   });
 }
 inv.hallOfFame=input.hallOfFame.filter(r=>r.data.competitionId===competitionId&&seasonIds.has(txt(r.data.seasonId)));
 const entry=buildPlayerCleanupAudit(inv,competitionId).entries[0];
 const active=entry.memberships.filter(m=>seasons.some(s=>s.id===m.seasonId&&(s.data.status==="active"||s.data.status==="draft")&&(m.phase!=="finalStage"||s.data.finalStageClosed!==true))&&["active","roster"].includes(m.status)&&teamChecks.some(t=>t.active&&t.seasonId===m.seasonId&&t.teamId===m.teamId));
 const awards=inv.hallOfFame.filter(r=>r.data.playerId===playerId&&r.data.winnerType==="player"&&r.data.status==="published").map(r=>({name:txt(r.data.category)||"Riconoscimento storico",season:txt(r.data.seasonLabel)||r.data.seasonId as string}));
 const profileAwards=Array.isArray(player.data.achievements)?player.data.achievements.map(obj).filter(a=>a.competitionId===competitionId&&seasonIds.has(txt(a.seasonId))&&txt(a.title)).map(a=>({name:txt(a.title),season:txt(a.seasonLabel)||txt(a.seasonId)})):[];
 const name=[entry.firstName,entry.lastName].filter(Boolean).join(" ")||"Giocatore";
 const protections=[
 ...[...new Set(active.map(m=>m.teamName))].map(team=>name+" è presente nella rosa di "+team+" e non può essere eliminato. Procedi prima a svincolarlo."),
 ...[...awards,...profileAwards].map(a=>name+" ha ricevuto "+a.name+" ("+a.season+"). Riconoscimento protetto.")
 ];
 // Never turn incomplete inventory into an eligibility claim. Counts are separate sources.
 return {name,competitionId,playerId,protections,memberships:entry.memberships,matches:entry.matches,historical:entry.historical,reviewReasons:entry.reviewReasons.filter(r=>r!=="SOGLIA_NON_CERTIFICABILE"),publishedReportAppearances:entry.publishedReportAppearances,goals:entry.goalsFromReports,assists:entry.assistsFromReports,yellowCards:entry.matches.reduce((s,m)=>s+m.yellowCards,0),redCards:entry.matches.reduce((s,m)=>s+m.redCards,0),productionWriteAuthorized:false as const,deletionAuthorized:false as const,inspectionOnly:true as const};
}
export type IndividualInspection=ReturnType<typeof buildIndividualInspection>;
