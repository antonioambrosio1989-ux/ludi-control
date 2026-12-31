import type { MatchWizardData } from "../../types/MatchWizardData";
import type { Match } from "../../types/Match";
import type { PlayerProfile } from "../../types/PlayerProfile";
type Inputs = {
  match: Pick<Match,"id"|"status"|"homeTeamId"|"awayTeamId">;
  current: MatchWizardData;
  baseline?: MatchWizardData;
  competitionId?: string;
  profiles: readonly Pick<PlayerProfile,"id"|"competitionId"|"firstName"|"lastName">[];
  knownIds: readonly string[];
  teamNames: {home:string;away:string};
};
type HistoricalReviewPlayer = {
  id:string; name:string; teamId:string; teamName:string; role?:"Portiere";
};
/** Read-only fallback for documented historical attendance. No memberships or
 * new participants are created, and unknown identities remain unresolved. */
export function resolvePublishedReviewPlayers({match,current,baseline,competitionId,profiles,knownIds,teamNames}:Inputs):HistoricalReviewPlayer[]{
  if(!baseline||!competitionId||match.status!=="played"||baseline.matchId!==match.id||current.matchId!==match.id) return [];
  const known=new Set(knownIds.map(String));
  const result:HistoricalReviewPlayer[]=[];
  for(const [side,key,other,team] of [
    ["home","homePresentPlayerIds","awayPresentPlayerIds",String(match.homeTeamId)],
    ["away","awayPresentPlayerIds","homePresentPlayerIds",String(match.awayTeamId)],
  ] as const){
    for(const id of current[key]){
      if(known.has(id)||!/^[A-Za-z0-9_-]{1,180}$/.test(id))continue;
      if(current[key].filter(x=>x===id).length!==1||current[other].includes(id)||!baseline[key].includes(id)||baseline[other].includes(id))continue;
      const before=baseline.performances[id],after=current.performances[id];
      if(!before||!after||before.playerId!==id||after.playerId!==id||String(before.teamId)!==team||String(after.teamId)!==team)continue;
      const p=profiles.filter(x=>x.id===id&&x.competitionId===competitionId);
      if(p.length!==1||!p[0].firstName?.trim()||!p[0].lastName?.trim())continue;
      const name=[p[0].firstName.trim(),p[0].lastName.trim()].join(" ");
      if(/^giocatore(?: senza nome)?$/i.test(name))continue;
      known.add(id);
      // A goalkeeper is recognized only from recorded data; never guess a field-player role.
      result.push({id,name,teamId:team,teamName:teamNames[side],...(typeof before.goalsConceded==="number"?{role:"Portiere" as const}:{})});
    }
  }
  return result;
}
