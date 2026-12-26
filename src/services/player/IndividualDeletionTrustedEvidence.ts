/** FINAL8: internal evidence from the same complete inventory consumed by the
 * atomic planner. Unknown or overlapping statistics block instead of guessing.
 * The planner independently checks all operational references and protections.
 */
import type {IndividualEmulatorFence} from "./IndividualDeletionEmulatorFence";
import type {IndividualDeletionEvidence,SeasonCareerEvidence,RosterEvidence,RecognitionEvidence,CareerStats} from "./IndividualPlayerDeletionPolicy";
type Data=Record<string,unknown>;
type Inventory=IndividualEmulatorFence["inventory"];
const id=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,180}$/.test(v);
const str=(v:unknown):v is string=>typeof v==="string"&&!!v.trim();
const obj=(v:unknown):v is Data=>!!v&&typeof v==="object"&&!Array.isArray(v);
const count=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
const keys=["appearances","goals","assists","yellowCards","redCards"] as const;
const zero=():CareerStats=>({appearances:0,goals:0,assists:0,yellowCards:0,redCards:0});
function need(x:unknown):asserts x{if(!x)throw Error("F8_EVIDENCE");}
const norm=(s:string)=>s.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().trim().replace(/\s+/g," ");
function has(v:unknown,p:string):boolean{
 if(typeof v==="string")return v===p;
 if(Array.isArray(v))return v.some(x=>has(x,p));
 return obj(v)&&Object.entries(v).some(([k,x])=>k===p||has(x,p));
}
export function deriveIndividualDeletionEvidence(i:Inventory,cid:string,pid:string):IndividualDeletionEvidence{
 need(i.status==="INVENTORY_LOCAL_COMPLETE"&&id(cid)&&id(pid));
 const byPath=new Map(i.documents.map(d=>[d.path,d.data]));
 need(byPath.size===i.documents.length);
 const root=(r:string)=>i.documents.filter(d=>d.path.split("/").length===2&&d.path.startsWith(r+"/"));
 const p=byPath.get("players/"+pid);
 need(p&&p.competitionId===cid&&str(p.firstName)&&str(p.lastName));
 const name=p.firstName+" "+p.lastName, unresolved=new Set<string>(),memberships:RosterEvidence[]=[],recognitions:RecognitionEvidence[]=[];
 const seasons:SeasonCareerEvidence[]=root("seasons").filter(d=>d.data.competitionId===cid).map(d=>{
  const sid=d.path.split("/")[1],state=d.data.status;
  need(id(sid)&&(state==="active"||state==="completed"||state==="draft"));
  return {competitionId:cid,seasonId:sid,seasonLabel:str(d.data.name)?d.data.name:sid,state,hasReferences:false,teams:[],stats:zero()};
 });
 const map=new Map(seasons.map(s=>[s.seasonId,s]));
 const current=seasons.filter(s=>s.state==="active"||byPath.get("seasons/"+s.seasonId)?.isCurrent===true);
 need(current.length<=1&&(!current.length||current[0].state==="active"&&byPath.get("seasons/"+current[0].seasonId)?.isCurrent===true));
 const season=(sid:unknown)=>{
  const s=typeof sid==="string"?map.get(sid):undefined;
  if(!s){unresolved.add("STAGIONE_NON_VERIFICATA");return undefined;}
  s.hasReferences=true;return s;
 };
 for(const r of ["seasonPlayers","finalStagePlayers"] as const)for(const d of root(r)){
  if(d.data.playerId!==pid)continue;
  const s=season(d.data.seasonId),tid=d.data.teamId;
  if(!s||!id(tid)||d.data.competitionId!==undefined&&d.data.competitionId!==cid){unresolved.add("ROSA");continue;}
  const team=byPath.get("teams/"+tid),label=str(team?.name)?team.name:tid;
  if(!s.teams.some(t=>t.teamId===tid))s.teams=[...s.teams,{teamId:tid,name:label}];
  const sd=byPath.get("seasons/"+s.seasonId),e=byPath.get("seasons/"+s.seasonId+"/teamEntries/"+tid),w=byPath.get("seasons/"+s.seasonId+"/withdrawalRegistrations/"+tid);
  const active=s.state!=="completed";
  if(active&&!e)unresolved.add("SQUADRA_NON_VERIFICATA");
  memberships.push({competitionId:cid,seasonId:s.seasonId,playerId:pid,teamId:tid,teamName:label,phase:r==="seasonPlayers"?"regularSeason":"finalStage",rosterActive:active&&(r==="seasonPlayers"?d.data.status==="active":sd?.finalStageClosed!==true),teamActive:active&&e?.status==="active"&&!(w?.state==="active"&&w.effectsApplied===true)});
 }
 const archiveSeasons=new Set<string>(),reportSeasons=new Set<string>();
 for(const d of root("historicalPlayerSeasonStats"))if(d.data.playerId===pid){
  const s=season(d.data.seasonId);
  if(!s||d.data.competitionId!==cid||archiveSeasons.has(s.seasonId)||!keys.every(k=>count(d.data[k]))){unresolved.add("STORICO_NON_RICONCILIATO");continue;}
  archiveSeasons.add(s.seasonId);s.stats=Object.fromEntries(keys.map(k=>[k,d.data[k]])) as CareerStats;
 }
 if(Array.isArray(p.historicalImportSources))for(const x of p.historicalImportSources){
  const s=obj(x)?season(x.seasonId):undefined;
  if(!s||!archiveSeasons.has(s.seasonId))unresolved.add("IMPORT_STORICO_NON_RICONCILIATO");
 }
 else if(p.historicalImportSources!==undefined)unresolved.add("IMPORT_STORICO");
 for(const r of ["matchReports","finalStageMatchReports"] as const)for(const d of root(r)){
  if(!has(d.data,pid))continue;
  const mid=d.path.split("/")[1],m=byPath.get((r==="matchReports"?"matches":"finalStageMatches")+"/"+mid),s=season(m?.seasonId);
  const data=d.data.data,perf=obj(data)&&obj(data.performances)?data.performances[pid]:undefined;
  if(!s||!m||d.data.seasonId!==s.seasonId||d.data.matchId!==mid||d.data.status!=="published"||!["played","finished"].includes(String(m.status))||!obj(data)||!obj(perf)||perf.playerId!==pid||!["rated","sv"].includes(String(perf.status))||!keys.slice(1).every(k=>count(perf[k]))||!s.stats){unresolved.add("TABELLINO_NON_RICONCILIATO");continue;}
  if(archiveSeasons.has(s.seasonId)){unresolved.add("SOVRAPPOSIZIONE_STORICO_TABELLINI");continue;}
  reportSeasons.add(s.seasonId);
  s.stats.appearances++;
  for(const k of keys.slice(1))s.stats[k]+=Number(perf[k]);
  if(data.mvpPlayerId===pid)recognitions.push({competitionId:cid,playerId:pid,seasonId:s.seasonId,seasonLabel:s.seasonLabel,label:"Man of the Match",source:"match",status:"confirmed"});
 }
 for(const s of seasons)if(s.hasReferences&&!archiveSeasons.has(s.seasonId)&&!reportSeasons.has(s.seasonId)&&s.state==="completed")unresolved.add("TOTALI_STORICI_NON_VERIFICATI");
 for(const r of ["hallOfFame","hallOfChampions","matchweekAwards","mvps","bestOfTheMonth"] as const)for(const d of root(r)){
  const v=d.data;
  const fields=r==="matchweekAwards"?[v.confirmedMvpPlayerId,v.confirmedMvpPlayer,v.confirmedLineup,v.confirmedTeamOfWeekPlayers,v.goalOfTheWeek]:v;
  const nameless=r==="hallOfFame"&&v.winnerType==="player"&&!v.playerId&&str(v.winnerName)&&[norm(name),norm(p.lastName+" "+p.firstName)].includes(norm(v.winnerName))&&(v.competitionId===cid||v.competitionId===undefined);
  if(!has(fields,pid)&&!nameless)continue;
  const s=typeof v.seasonId==="string"?map.get(v.seasonId):undefined;
  if(!s||nameless){unresolved.add("PREMIO_NON_VERIFICATO");continue;}
  recognitions.push({competitionId:cid,playerId:pid,seasonId:s.seasonId,seasonLabel:s.seasonLabel,label:str(v.category)?v.category:r,source:r==="matchweekAwards"?"weekly":r==="bestOfTheMonth"?"monthly":"historical",status:"confirmed"});
 }
 if(p.achievements!==undefined&&(!Array.isArray(p.achievements)||p.achievements.length))unresolved.add("PREMI_PROFILO");
 return {competitionId:cid,playerId:pid,currentSeasonId:current[0]?.seasonId??null,...(!current.length?{noCurrentSeasonVerified:true as const}:{}),profile:{competitionId:cid,playerId:pid,name},complete:!unresolved.size,unresolvedReferences:[...unresolved].sort(),seasons,memberships,recognitions};
}
