import {projectOfficialPenaltySnapshot,type OfficialPenaltySnapshot} from "./OfficialPenaltySnapshot";
import {calculateStandings,type StandingRow} from "./StandingsCalculator";
import {buildStandingsMovementMap} from "./StandingsMovement";
import type {Match} from "../../types/Match";
import type {CloudMatchReport} from "../match/FirebaseMatchReportRepository";
import type {PenaltyEvaluation, ManualPenalty} from "./StandingsPenalties";

export type OfficialPenaltyHistoryRow={matchweek:number;completed:boolean;rows:StandingRow[]};
export type OfficialPenaltyStandings={rows:StandingRow[];movement:Record<string,"up"|"down"|"same">;history?:OfficialPenaltyHistoryRow[];eligibleTeamIds?:string[];roundsPerPair?:1|2};
/** Manual deductions apply retroactively to comparison snapshots; automatic
 * deductions enter only if their specific fixture is included in that snapshot.
 * Use evaluations from the COMPLETE calendar, never recalculate against a subset. */
export function penaltyDeductionsForMatches(manual:readonly ManualPenalty[],evaluations:readonly PenaltyEvaluation[],
    effectiveIds:readonly string[],matchIds:ReadonlySet<string>){
  const eligible=new Set(effectiveIds),result=new Map<string,number>();
  const add=(id:string,points:number)=>{
    if(eligible.has(id)&&points>0)result.set(id,(result.get(id)??0)+points);
  };
  for(const row of manual)add(row.teamId,row.points);
  for(const row of evaluations)if(matchIds.has(row.matchId))add(row.loserTeamId,row.points);
  return result;
}
/** All sporting inputs and the policy are from the same transactional snapshot.
 * Compact inputs are used only for the standings calculator, not player stats. */
export function buildOfficialPenaltyStandings(snapshot:OfficialPenaltySnapshot,includeHistory=false):OfficialPenaltyStandings|null{
  if(snapshot.registry===undefined)return null;
  const p=projectOfficialPenaltySnapshot(snapshot);
  const teams=new Set(p.effectiveTeamIds);
  const matches=p.sportingMatches.filter(m=>m.published&&(m.matchType??"regularSeason")==="regularSeason"&&
    teams.has(String(m.homeTeamId))&&teams.has(String(m.awayTeamId))) as unknown as Match[];
  const ids=new Set(matches.map(m=>String(m.id)));
  const reports=p.sportingReports.filter(r=>ids.has(String(r.matchId))) as unknown as CloudMatchReport[];
  const competitionId=String(snapshot.season.competitionId);
  const rows=calculateStandings(matches,reports,{competitionId,teamIds:p.effectiveTeamIds,penaltyDeductions:new Map(p.deductions.map(r=>[r.teamId,r.points]))});
  const movement=Object.fromEntries(buildStandingsMovementMap({standings:rows,matches,reports,competitionId,
    previousDeductions:ids=>penaltyDeductionsForMatches(p.registry.policy.manual,p.evaluations,p.effectiveTeamIds,ids)}));
  if(!includeHistory)return {rows,movement};
  // History uses only concluded official fixtures. It does not redistribute
  // automatic deductions using a truncated calendar or provisional live scores.
  const reported=new Set(reports.map(r=>String(r.matchId)));
  const concluded=matches.filter(m=>reported.has(String(m.id))||m.status==="finished"||m.status==="played"||m.status==="walkover");
  const history:OfficialPenaltyHistoryRow[]=[];
  if(matches.some(m=>!Number.isSafeInteger(m.matchweek)||m.matchweek<1||m.matchweek>512))throw Error("Matchweek storico non valido.");
  const weeks=[...new Set([0,...matches.map(m=>Number(m.matchweek))])].sort((a,b)=>a-b);
  for(const matchweek of weeks){
    const subset=concluded.filter(m=>Number(m.matchweek)<=matchweek);
    const ids=new Set(subset.map(m=>String(m.id)));
    history.push({matchweek,completed:subset.some(m=>Number(m.matchweek)===matchweek),rows:calculateStandings(subset,reports.filter(r=>ids.has(String(r.matchId))),{
      competitionId,teamIds:p.effectiveTeamIds,penaltyDeductions:penaltyDeductionsForMatches(p.registry.policy.manual,p.evaluations,p.effectiveTeamIds,ids)
    })});
  }
  // The format belongs to the same verified server snapshot as the rows.
  const format=snapshot.season.format;
  if(format!=="single_round_robin"&&format!=="double_round_robin")throw Error("Formato stagione non verificabile.");
  return {rows,movement,history,eligibleTeamIds:p.activeTeamIds.slice().sort(),roundsPerPair:format==="single_round_robin"?1:2};
}
