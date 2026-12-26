/** M04D3C. Closed voting records are immutable evidence, not player registries.
 * Retaining references requires a later reader/executor contract. Never rewrites ballots.
 */
import type { BuildXiCandidate, BuildXiTieBreakDecisions, BestOfMonthAwardKey, VotingCandidate } from "@/src/types/GamesVoting";
import { buildBestOfMonthFinalDecision } from "@/src/services/games/voting/BestOfMonthDecisionRules";
import { assertBuildXiCandidateSnapshot } from "@/src/services/games/voting/BuildXiRules";
import { buildBuildXiVotingResults } from "@/src/services/games/voting/BuildXiVotingResults";
import type { OperationalDocument } from "./IndividualDeletionLineupProjection";

type Data=Record<string,unknown>;
type Contains=(v:unknown,id:string)=>boolean;
const plain=(v:unknown):v is Data=>!!v&&typeof v==="object"&&!Array.isArray(v)&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null);
const id=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,250}$/.test(v)&&!["__proto__","constructor","prototype"].includes(v);
const text=(v:unknown):v is string=>typeof v==="string"&&v.trim().length>0;
const integer=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
function check(v:unknown,reason:string):asserts v {if(!v)throw Error(reason);}
const keys=["player_of_the_month","goal_of_the_month","save_of_the_month"] as const;
const roles=["goalkeeper","defender","midfielder","forward"] as const;
const fields=["goalkeeperId","defenderIds","midfielderIds","forwardIds"] as const;
const allowedBallot=["votingId","userId","gameId","competitionId","seasonId","type","locked","submittedAt","awardKey","optionId","lineup"];
const allowedMonthly=["id","label","description","imageUrl","videoUrl","playerId","teamId","teamName"];
const allowedXi=["playerId","seasonPlayerId","teamId","playerName","teamName","originalRole","buildXiRole","appearances","availableTeamMatches","appearanceRate","photoUrl","futRating","futCard","teamLogoUrl","competitionName","competitionLogoUrl"];
const allowedDecision=["awardKey","pollResult","refereeCandidateId","organizer1CandidateId","organizer2CandidateId","pointsByCandidateId","winnerCandidateId","winnerPlayerId","tieBreak","status","finalizedAtMs"];
const only=(v:Data,allowed:readonly string[])=>Object.keys(v).every(k=>allowed.includes(k));
function same(a:unknown,b:unknown):boolean{
 if(Array.isArray(a)&&Array.isArray(b))return a.length===b.length&&a.every((x,i)=>same(x,b[i]));
 if(plain(a)&&plain(b))return Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>Object.prototype.hasOwnProperty.call(b,k)&&same(a[k],b[k]));
 return a===b;
}
export function verifyFrozenVoting(row:OperationalDocument,sid:string,cid:string,pid:string,aliases:readonly string[],byPath:ReadonlyMap<string,OperationalDocument>,observedAtMs:unknown,contains:Contains):Set<string>{
 const d=row.data,parts=row.path.split("/"),pollId=parts[1];
 check(parts.length===2&&parts[0]==="gamesVotingPolls"&&id(pollId)&&id(d.gameId)&&d.seasonId===sid&&d.competitionId===cid&&
   (d.id===undefined||d.id===pollId)&&(d.competitionIds===undefined||same(d.competitionIds,[cid])),"D3C_VOTING_SCOPE");
 check(["closed","archived"].includes(String(d.status))&&!Object.entries(d).some(([k,v])=>/maintenanceoperation/i.test(k)&&v!==null&&v!==undefined&&v!==""),"D3C_VOTING_OPEN_OR_MAINTENANCE");
 const residual={...d};
 const ballots=[...byPath.values()].filter(r=>r.path.startsWith("gamesBuildXiSubmissions/")&&r.data.votingId===pollId);
 const seen=new Set<string>();
 const accepted=new Set([row.path]);
 const has=(v:unknown)=>aliases.some(a=>contains(v,a));
 check(!has(row.path),"D3C_VOTING_PATH");
 for(const r of ballots){
   const b=r.data;
   check(r.path.split("/").length===2&&only(b,allowedBallot)&&id(b.userId)&&b.gameId===d.gameId&&b.type===d.type&&b.locked===true&&
     (b.competitionId===undefined||b.competitionId===cid)&&(b.seasonId===undefined||b.seasonId===sid),"D3C_BALLOT_UNKNOWN");
   const key=JSON.stringify([b.userId,b.awardKey??null]);
   check(!seen.has(key),"D3C_BALLOT_DUPLICATE");seen.add(key);
   const other={...b};delete other.optionId;delete other.lineup;
   check(!has(other)&&!has(r.path),"D3C_BALLOT_UNKNOWN_REF");
   accepted.add(r.path);
 }
 let involved=false;
 if(d.type==="best_of_the_month"){
   const config=d.bestOfMonth,decisions=d.bestOfMonthDecisions;
   check(plain(config)&&plain(config.awards)&&plain(decisions)&&Object.keys(config.awards).length===3&&
     Object.keys(decisions).length===3&&integer(config.closesAtMs)&&integer(observedAtMs)&&config.closesAtMs<=observedAtMs,
     "D3C_MONTHLY_NOT_FINAL");
   check(ballots.every(r=>keys.includes(r.data.awardKey as BestOfMonthAwardKey)&&id(r.data.optionId)&&r.data.lineup===undefined),"D3C_BALLOT_UNKNOWN");
   const cfgRest={...config};delete cfgRest.awards;check(!has(cfgRest),"D3C_VOTING_UNKNOWN_REF");
   for(const key of keys){
     const award=config.awards[key],decision=decisions[key];
     check(plain(award)&&award.key===key&&Array.isArray(award.candidates)&&only(award,["key","title","candidates"])&&
        plain(decision)&&only(decision,allowedDecision)&&decision.awardKey===key&&decision.status==="finalized"&&
        integer(decision.finalizedAtMs)&&decision.finalizedAtMs>=config.closesAtMs&&decision.finalizedAtMs<=observedAtMs&&
        id(decision.winnerPlayerId)&&id(decision.refereeCandidateId)&&id(decision.organizer1CandidateId)&&id(decision.organizer2CandidateId)&&
        plain(decision.pollResult),"D3C_MONTHLY_NOT_FINAL");
     const candidateIds=new Set<string>();
     for(const c of award.candidates){
       check(plain(c)&&only(c,allowedMonthly)&&id(c.id)&&id(c.playerId)&&text(c.label)&&!candidateIds.has(c.id),"D3C_CANDIDATE_IDENTITY");
       candidateIds.add(c.id);
       const rest={...c};delete rest.id;delete rest.playerId;
       check(!has(rest)&&(!has(c.id)||c.playerId===pid)&&(!has(c.playerId)||c.playerId===pid),"D3C_CANDIDATE_UNKNOWN_REF");
       if(c.playerId===pid)involved=true;
     }
     const candidates=award.candidates as VotingCandidate[];
     const votes=ballots.filter(r=>r.data.awardKey===key);
     check(votes.every(r=>candidateIds.has(String(r.data.optionId))),"D3C_BALLOT_CANDIDATE");
     const result=buildBestOfMonthFinalDecision({
       awardKey:key,candidates,
       ranked:candidates.map(c=>({id:c.id,votes:votes.filter(r=>r.data.optionId===c.id).length})),
       resolvedPublicWinnerCandidateId:typeof decision.pollResult.resolvedWinnerId==="string"?decision.pollResult.resolvedWinnerId:undefined,
       refereeCandidateId:decision.refereeCandidateId,organizer1CandidateId:decision.organizer1CandidateId,organizer2CandidateId:decision.organizer2CandidateId
     });
     const {winnerPlayerId,status,finalizedAtMs,...saved}=decision;
     check(same(saved,result)&&candidates.find(c=>c.id===result.winnerCandidateId)?.playerId===winnerPlayerId,"D3C_MONTHLY_RESULT_CONFLICT");
     check(winnerPlayerId!==pid,"D3C_PROTECTED_AWARD_WINNER");
   }
   delete residual.bestOfMonth;delete residual.bestOfMonthDecisions;
 }else if(d.type==="build_xi"){
   check(Array.isArray(d.candidates)&&typeof d.eligibilityRate==="number"&&d.candidateCount===d.candidates.length,"D3C_XI_CANDIDATES");
   for(const c of d.candidates){
     check(plain(c)&&only(c,allowedXi)&&id(c.playerId)&&id(c.seasonPlayerId)&&text(c.playerName)&&id(c.teamId)&&text(c.teamName),"D3C_CANDIDATE_IDENTITY");
     const reg=byPath.get("seasonPlayers/"+c.seasonPlayerId)?.data;
     // Exact roster bridge is required for the identity being deleted.
     if(has(c.playerId)||has(c.seasonPlayerId)){
       check(c.playerId===pid&&reg?.playerId===pid&&reg.seasonId===sid,"D3C_XI_ROSTER_CONFLICT");
       involved=true;
     }
     const rest={...c};delete rest.playerId;delete rest.seasonPlayerId;
     check(!has(rest),"D3C_CANDIDATE_UNKNOWN_REF");
   }
   const candidates=d.candidates as BuildXiCandidate[];
   assertBuildXiCandidateSnapshot(candidates,d.eligibilityRate);
   const known=new Set(candidates.map(c=>c.playerId));
   check(ballots.length>0&&ballots.every(r=>{
     const b=r.data,l=b.lineup;
     return b.awardKey===undefined&&b.optionId===undefined&&plain(l)&&only(l,fields)&&
       id(l.goalkeeperId)&&known.has(l.goalkeeperId)&&fields.slice(1).every(k=>Array.isArray(l[k])&&(l[k] as unknown[]).every(v=>id(v)&&known.has(v)));
   }),"D3C_BALLOT_CANDIDATE");
   const ties=d.buildXiTieBreakDecisions??{};
   check(plain(ties)&&only(ties,roles)&&Object.values(ties).every(v=>Array.isArray(v)&&v.every(x=>id(x)&&known.has(x))&&new Set(v).size===v.length),"D3C_XI_TIE_UNKNOWN");
   const {result,submissionCount}=buildBuildXiVotingResults({candidates,submissions:ballots.map(r=>r.data),tieBreakDecisions:ties as BuildXiTieBreakDecisions});
   check(submissionCount===ballots.length&&result.invalidSubmissionCount===0&&result.tieRoles.length===0&&result.finalLineup,"D3C_XI_RESULT_UNRESOLVED");
   for(const role of Object.keys(ties))check(same(ties[role],result.tieBreaks[role as typeof roles[number]]?.selectedPlayerIds),"D3C_XI_TIE_CONFLICT");
   check(!contains(result.finalLineup,pid),"D3C_PROTECTED_AWARD_WINNER");
   delete residual.candidates;delete residual.buildXiTieBreakDecisions;
 }else throw Error("D3C_VOTING_TYPE_REVIEW");
 check(involved&&!has(residual),"D3C_VOTING_UNKNOWN_REF");
 return accepted;
}
