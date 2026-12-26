import type {OfficialPenaltyStandings,OfficialPenaltyHistoryRow} from "./OfficialPenaltyStandings";
import type {StandingRow} from "./StandingsCalculator";
/** Select the last verified snapshot not later than the selected sporting matchweek. */
export function standingsThroughMatchweek(history:readonly OfficialPenaltyHistoryRow[],matchweek:number):StandingRow[]{
  if(!Number.isSafeInteger(matchweek)||matchweek<0||!history.length||history[0].matchweek!==0)throw Error("Storico classifica non verificato.");
  return (history.slice().reverse().find(row=>row.matchweek<=matchweek)??history[0]).rows;
}
function validateRows(rows:StandingRow[]):Set<string>{
  if(!Array.isArray(rows))throw Error("Classifica non valida.");
  const ids=new Set<string>();
  for(const row of rows){
    if(!row||typeof row.teamId!=="string"||!/^[-\w]{1,128}$/.test(row.teamId)||ids.has(row.teamId)||
      ![row.played,row.won,row.drawn,row.lost,row.goalsFor,row.goalsAgainst].every(n=>Number.isSafeInteger(n)&&n>=0)||
      row.played!==row.won+row.drawn+row.lost||row.goalDifference!==row.goalsFor-row.goalsAgainst||
      !Number.isSafeInteger(row.points)||!Number.isSafeInteger(row.penaltyPoints??0)||(row.penaltyPoints??0)<0||
      row.points!==3*row.won+row.drawn-(row.penaltyPoints??0))throw Error("Riga classifica non valida.");
    ids.add(row.teamId);
  }
  if(rows.some((r,i)=>i>0&&(rows[i-1].points<r.points||(rows[i-1].points===r.points&&rows[i-1].goalDifference<r.goalDifference))))throw Error("Ordinamento classifica non valido.");
  return ids;
}
/** Explicit null = no configured policy. Missing or malformed data is not zero. */
export function parseOfficialPenaltyStandings(value:unknown,seasonId:string,requireHistory=false):OfficialPenaltyStandings|null{
  if(!value||typeof value!=="object")throw Error("Classifica ufficiale non disponibile.");
  const root=value as Record<string,unknown>;
  if(root.seasonId!==seasonId||root.verified!==true)throw Error("Classifica ufficiale non verificata.");
  const p=root.penaltyStandings;
  if(p===null)return null;
  if(!p||typeof p!=="object")throw Error("Penalizzazioni non verificate.");
  const {rows,movement,history,eligibleTeamIds,roundsPerPair}=p as OfficialPenaltyStandings;
  if(!Array.isArray(rows)||!movement||typeof movement!=="object"||Array.isArray(movement))throw Error("Classifica non valida.");
  const ids=validateRows(rows);
  for(const id of ids)if(!["up","down","same"].includes(movement[id]))throw Error("Movimento classifica non valido.");
  if(Object.keys(movement).length!==ids.size||Object.keys(movement).some(id=>!ids.has(id)))throw Error("Movimento classifica incoerente.");
  if(history===undefined){if(requireHistory)throw Error("Storico classifica mancante.");return {rows,movement};}
  if(!Array.isArray(history)||!history.length||history[0]?.matchweek!==0)throw Error("Storico classifica non valido.");
  let last=-1;
  for(const row of history){
    if(!row||!Number.isSafeInteger(row.matchweek)||row.matchweek<=last||row.matchweek>512||typeof row.completed!=="boolean"||
      (row.matchweek===0&&row.completed))throw Error("Matchweek storico non valido.");
    const historyIds=validateRows(row.rows);
    if(historyIds.size!==ids.size||[...historyIds].some(id=>!ids.has(id)))throw Error("Squadre storico incoerenti.");
    last=row.matchweek;
  }
  if(!Array.isArray(eligibleTeamIds)||new Set(eligibleTeamIds).size!==eligibleTeamIds.length||
      eligibleTeamIds.some(id=>typeof id!=="string"||!ids.has(id)))throw Error("Squadre aventi diritto non verificate.");
  if(roundsPerPair!==1&&roundsPerPair!==2)throw Error("Formato stagione non verificato.");
  return {rows,movement,history,eligibleTeamIds,roundsPerPair};
}


/** Fresh verified read for non-hook consumers. Never silently fall back on HTTP/parser failure. */
export async function fetchOfficialPenaltyStandings(seasonId:string):Promise<OfficialPenaltyStandings|null>{
  const response=await fetch(`/api/public/seasons/${encodeURIComponent(seasonId)}/withdrawal-state`,{cache:"no-store"});
  if(!response.ok)throw Error("Classifica ufficiale non disponibile.");
  return parseOfficialPenaltyStandings(await response.json(),seasonId);
}
