/** M04D3B. Pure internal sporting-reference validation. No writes or authorization.
 * Preserve official sporting records verbatim; they are not player profiles.
 * An eventual executor must enforce the retained-reference contract and verify
 * consuming views before allowing deletion. Active discipline is never cancelled.
 */
import {createHash} from "node:crypto";
import {validateMergeTransfers} from "./playerMergeTransfers";
import type { OperationalDocument } from "./IndividualDeletionLineupProjection";
type Data=Record<string,unknown>;
type Contains=(v:unknown,id:string)=>boolean;
type Entry={id:string,data:Data};
const id=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,250}$/.test(v);
const text=(v:unknown):v is string=>typeof v==="string"&&v.trim().length>0;
const plain=(v:unknown):v is Data=>!!v&&typeof v==="object"&&!Array.isArray(v)&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null);
const n=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
const distinctIds=(v:unknown):v is string[]=>Array.isArray(v)&&v.every(id)&&new Set(v).size===v.length;
const requireThat=(ok:unknown,reason:string)=>{if(!ok)throw Error(reason);};
const allowedTransfer=new Set(["id","seasonId","playerId","competitionId","fromTeamId","toTeamId","effectiveDate","seasonPlayerId","createdAt"]);
export function verifiedTransferIds(rosters:Entry[],docs:Entry[],pid:string,cid:string){
  for(const r of rosters){
    if(Array.isArray(r.data.transferHistory))for(const t of r.data.transferHistory)
      requireThat(plain(t)&&Object.keys(t).every(k=>allowedTransfer.has(k)),"D3B_TRANSFER_FIELDS");
  }
  const approved=validateMergeTransfers(rosters,docs,pid,cid);
  for(const d of docs)if(approved.has(d.id)){
    requireThat(Object.keys(d.data).every(k=>allowedTransfer.has(k)),"D3B_TRANSFER_FIELDS");
  }
  return approved;
}
function closedMatch(byPath:ReadonlyMap<string,OperationalDocument>,mid:unknown,sid:string):boolean{
  if(!id(mid))return false;
  const regular=byPath.get("matches/"+mid)?.data,final=byPath.get("finalStageMatches/"+mid)?.data;
  if(!!regular===!!final)return false;
  const m=regular??final;
  return !!m&&m.seasonId===sid&&["played","finished","walkover"].includes(String(m.status));
}
const disciplineRoots=new Set(["disciplinaryRecords","disciplinarySuspensions","officialCommunications","finalStageOfficialCommunications"]);
export function isDisciplineRoot(root:string){return disciplineRoots.has(root);}
function validateClosedSuspension(d:Data,sid:string,pid:string,byPath:ReadonlyMap<string,OperationalDocument>){
  requireThat(d.playerId===pid&&d.seasonId===sid&&text(d.playerName)&&id(d.teamId)&&text(d.teamName)&&
    ["directRed","yellowAccumulation","sportsJudge"].includes(String(d.reason)),"D3B_SUSPENSION_SCOPE");
  // For a cancellation the legacy remaining counter can still contain the
  // unserved amount. Do not repair it here; preserve only fully reconciled rows.
  requireThat(["completed","cancelled"].includes(String(d.status))&&n(d.totalMatches)&&d.totalMatches>0&&
    n(d.servedMatches)&&n(d.remainingMatches)&&d.remainingMatches===0&&d.servedMatches<=d.totalMatches&&
    (d.status!=="completed"||d.servedMatches===d.totalMatches),"D3B_SUSPENSION_OPEN_OR_INCONSISTENT");
  if(d.sourceMatchId!==undefined)requireThat(closedMatch(byPath,d.sourceMatchId,sid),"D3B_SUSPENSION_MATCH");
  if(d.servedMatchIds!==undefined)requireThat(distinctIds(d.servedMatchIds)&&d.servedMatchIds.every(mid=>closedMatch(byPath,mid,sid)),"D3B_SUSPENSION_MATCH");
  if(d.servedMatchweeks!==undefined)requireThat(Array.isArray(d.servedMatchweeks)&&d.servedMatchweeks.every(w=>n(w)&&w>0)&&new Set(d.servedMatchweeks).size===d.servedMatchweeks.length,"D3B_SUSPENSION_WEEK");
  if(d.sourceMatchweek!==undefined)requireThat(n(d.sourceMatchweek)&&d.sourceMatchweek>0,"D3B_SUSPENSION_WEEK");
  const servedIds=Array.isArray(d.servedMatchIds)?d.servedMatchIds:[];
  const servedWeeks=Array.isArray(d.servedMatchweeks)?d.servedMatchweeks:[];
  const finals=servedIds.filter(mid=>byPath.has("finalStageMatches/"+mid)).length;
  const regular=servedIds.length-finals;
  requireThat((!regular||!servedWeeks.length||regular===servedWeeks.length)&&
    d.servedMatches===finals+Math.max(regular,servedWeeks.length)&&
    !servedIds.includes(d.sourceMatchId),"D3B_SUSPENSION_SERVICE_HISTORY");
  if(d.reason==="sportsJudge")requireThat(id(d.sourceCommunicationId)&&id(d.sourceCommunicationSanctionId),"D3B_SUSPENSION_COMMUNICATION");
  else requireThat(id(d.sourceMatchId),"D3B_SUSPENSION_MATCH");
}
function checkSeasonDiscipline(byPath:ReadonlyMap<string,OperationalDocument>,sid:string,pid:string,contains:Contains){
  for(const r of byPath.values()){
    const root=r.path.split("/")[0],d=r.data;
    if(!["disciplinaryRecords","disciplinarySuspensions"].includes(root)||d.seasonId!==sid||(!contains(d,pid)&&!r.path.includes(pid)))continue;
    if(root==="disciplinarySuspensions")validateClosedSuspension(d,sid,pid,byPath);
    else {
      requireThat(r.path==="disciplinaryRecords/"+sid+"-"+pid&&d.playerId===pid&&text(d.playerName)&&id(d.teamId)&&text(d.teamName)&&
        n(d.seasonYellowCards)&&d.currentYellowCycle===0&&n(d.directRedCards)&&Array.isArray(d.activeSuspensionIds)&&
        d.activeSuspensionIds.length===0,"D3B_DISCIPLINE_OPEN_OR_INCONSISTENT");
      if(d.processedSourceMatchIds!==undefined)requireThat(distinctIds(d.processedSourceMatchIds)&&d.processedSourceMatchIds.every(mid=>closedMatch(byPath,mid,sid)),"D3B_DISCIPLINE_MATCH");
      if(d.lastProcessedMatchweek!==undefined)requireThat(n(d.lastProcessedMatchweek),"D3B_DISCIPLINE_WEEK");
    }
  }
}
export function validateFrozenDiscipline(row:OperationalDocument,sid:string,pid:string,byPath:ReadonlyMap<string,OperationalDocument>,contains:Contains){
  const root=row.path.split("/")[0],d=row.data;
  requireThat(row.path.split("/").length===2&&d.seasonId===sid,"D3B_DISCIPLINE_SCOPE");
  checkSeasonDiscipline(byPath,sid,pid,contains);
  if(root==="disciplinaryRecords"||root==="disciplinarySuspensions"){
    requireThat(d.playerId===pid&&d.id===row.path.split("/")[1],"D3B_DISCIPLINE_IDENTITY");
    const residual={...d};delete residual.playerId;delete residual.id;
    // The judge sanction ID is an official linkage, not a second player field.
    if(root==="disciplinarySuspensions"&&typeof d.sourceCommunicationSanctionId==="string"){
      const comm=["officialCommunications","finalStageOfficialCommunications"].map(k=>byPath.get(k+"/"+String(d.sourceCommunicationId))).filter(Boolean);
      requireThat(comm.length===1&&comm[0]?.data.status==="published"&&Array.isArray(comm[0]?.data.judgeSanctions)&&
        (comm[0]!.data.judgeSanctions as unknown[]).some(v=>plain(v)&&v.id===d.sourceCommunicationSanctionId&&v.playerId===pid),"D3B_SUSPENSION_COMMUNICATION");
      delete residual.sourceCommunicationSanctionId;
    }
    requireThat(!contains(residual,pid),"D3B_DISCIPLINE_UNKNOWN_REF");
    return;
  }
  requireThat(d.status==="published","D3B_COMMUNICATION_DRAFT");
  const fields=["judgeSanctions","directRedSanctions","accumulationSanctions","warnings"];
  let count=0;
  // Verify only exact named sanction/warning entries; do not make a blanket
  // exception for a communication containing an unknown embedding.
  const projected={...d};
  for(const field of fields){
    const values=d[field];
    if(!Array.isArray(values))throw Error("D3B_COMMUNICATION_SHAPE");
    projected[field]=values.filter((value:unknown)=>{
      if(!contains(value,pid))return true;
      if(!plain(value)||value.playerId!==pid||!id(value.id)||!text(value.playerName)||!text(value.teamName))throw Error("D3B_COMMUNICATION_IDENTITY");
      const entry={...value};delete entry.playerId;
      delete entry.id;
      if(contains(entry,pid))throw Error("D3B_COMMUNICATION_UNKNOWN_REF");
      if(field==="warnings"){
        requireThat(n(value.yellowCards)&&byPath.has("disciplinaryRecords/"+sid+"-"+pid),"D3B_COMMUNICATION_WARNING");
      }else{
        requireThat(n(value.suspensionMatches)&&value.suspensionMatches>0,"D3B_COMMUNICATION_SANCTION");
        const matches=[...byPath.values()].filter(r=>r.path.startsWith("disciplinarySuspensions/")&&r.data.playerId===pid&&r.data.seasonId===sid&&
          (field==="judgeSanctions"?
            r.data.sourceCommunicationId===row.path.split("/")[1]&&r.data.sourceCommunicationSanctionId===value.id:
            r.path==="disciplinarySuspensions/"+value.id));
        requireThat(matches.length===1,"D3B_COMMUNICATION_SUSPENSION_MISSING");
        const s=matches[0].data;
        validateClosedSuspension(s,sid,pid,byPath);
        requireThat(s.reason===(field==="judgeSanctions"?"sportsJudge":field==="directRedSanctions"?"directRed":"yellowAccumulation")&&s.totalMatches===value.suspensionMatches&&
          (value.teamId===undefined||value.teamId===s.teamId),"D3B_COMMUNICATION_SANCTION_CONFLICT");
      }
      count++;return false;
    });
  }
  requireThat(count>0&&!contains(projected,pid)&&!row.path.includes(pid),"D3B_COMMUNICATION_UNKNOWN_REF");
}
// Only the established legacy frozen quiz shape is eligible. Candidate names,
// prompt, answer order/index, facts, fingerprints and points remain unchanged.
export function projectClosedQuiz(row:OperationalDocument,pid:string,sid:string,cid:string,byPath:ReadonlyMap<string,OperationalDocument>,observedAtMs:unknown,contains:Contains):Data{
  const path=row.path.split("/"),d=row.data,week=byPath.get(path.slice(0,2).join("/"))?.data;
  const end=typeof week?.endsAt==="string"&&/^\d{4}-\d{2}-\d{2}T/.test(week.endsAt)?Date.parse(week.endsAt):NaN;
  const start=typeof week?.startsAt==="string"&&/^\d{4}-\d{2}-\d{2}T/.test(week.startsAt)?Date.parse(week.startsAt):NaN;
  requireThat(path.length===4&&path[0]==="gamesQuizWeeks"&&path[2]==="questions"&&week?.status==="closed"&&
    n(observedAtMs)&&Number.isFinite(start)&&Number.isFinite(end)&&start<end&&end<=observedAtMs,"D3B_QUIZ_NOT_CLOSED");
  requireThat(d.id===path[3]&&d.kind==="multiple_choice"&&d.challengeType==="stats_challenge"&&
    ["goals","assists","mvp","appearances","average_vote","clean_sheets"].includes(String(d.questionFamily))&&
    text(d.prompt)&&Array.isArray(d.answers)&&d.answers.length>=2&&d.answers.every(text)&&n(d.correctAnswerIndex)&&
    d.correctAnswerIndex<d.answers.length&&text(d.explanation)&&text(d.fingerprint)&&n(d.points),"D3B_QUIZ_SHAPE");
  const source=d.sourceSnapshot;
  if(!plain(source)||!distinctIds(source.playerIds)||!source.playerIds.includes(pid)||
     !Array.isArray(source.competitionIds)||source.competitionIds.length!==1||source.competitionIds[0]!==cid||
     !Array.isArray(source.seasonIds)||source.seasonIds.length!==1||source.seasonIds[0]!==sid)throw Error("D3B_QUIZ_SCOPE");
  const marker="archived-quiz-source-"+createHash("sha256").update(JSON.stringify([row.path,pid])).digest("hex");
  requireThat(!contains(d,marker),"D3B_QUIZ_COLLISION");
  const after={...d,sourceSnapshot:{...source,playerIds:source.playerIds.map(v=>v===pid?marker:v)}};
  requireThat(!contains(after,pid)&&!row.path.includes(pid),"D3B_QUIZ_UNKNOWN_REF");
  return after;
}
