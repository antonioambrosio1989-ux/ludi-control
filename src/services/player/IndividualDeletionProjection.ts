/** M04D1: local, pure planning primitives, no persistence or authorization. */
import { createHash } from "node:crypto";
import { createTemporaryLineupGuestId, isArchivedMatchPlayerId, parseTemporaryLineupGuestId } from "../match/TemporaryMatchPlayer";
import { evaluateIndividualPlayerDeletion, type IndividualDeletionEvidence, type DeletionMode } from "./IndividualPlayerDeletionPolicy";

type Data = Record<string, unknown>;
type Role = "Portiere" | "Difensore" | "Attaccante";
const plain = (v: unknown): v is Data => !!v && typeof v === "object" &&
  (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
const id = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v === v.trim() && !v.includes("/");
const textId = (v: unknown): string => typeof v === "string" ? v : Number.isSafeInteger(v) ? String(v) : "";
const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const roles: Role[] = ["Portiere", "Difensore", "Attaccante"];
function requireThat(v: unknown, code: string): asserts v {
  if (!v) throw new Error(code);
}
function exactRef(v: unknown, target: string, depth = 0): boolean {
  requireThat(depth < 100, "D1_DEPTH");
  if (typeof v === "string") return v === target || v.includes(target);
  if (typeof v === "number") return String(v) === target;
  if (v === null || typeof v === "boolean" || v === undefined) return false;
  if (Array.isArray(v)) return v.some(x => exactRef(x, target, depth + 1));
  requireThat(plain(v), "D1_UNSUPPORTED_PAYLOAD");
  return Object.entries(v).some(([k,x]) => k.includes(target) || exactRef(x,target,depth+1));
}
export type IndividualReference = {
  key: string;
  // Must come from a trusted server adapter; not the uploaded audit or UI.
  competitionId: string | null;
  seasonId: string | null;
  kind: "report" | "reportVersion" | "registration" | "historicalStats" |
    "identity" | "privateProfile" | "archive" | "discipline" | "lineup" | "voting" | "unknown";
};
export type ReferenceAction = "PRESERVE" | "PROJECT_REPORT" | "REMOVE_REGISTRATION" |
  "REMOVE_HISTORY" | "REMOVE_PROFILE_INDEX" | "REVIEW";
export function planIndividualDeletionReferences(
  evidence: IndividualDeletionEvidence, mode: DeletionMode, refs: readonly IndividualReference[]
) {
  const decision = evaluateIndividualPlayerDeletion(evidence, mode);
  const knownSeasons = new Set(evidence.seasons.filter(s => s.hasReferences).map(s => s.seasonId));
  const keys = new Set<string>();
  const entries = refs.map(ref => {
    let action: ReferenceAction = "REVIEW";
    let reason = "RIFERIMENTO_DA_VERIFICARE";
    const wellFormed = typeof ref.key === "string" && ref.key.length > 0 && !keys.has(ref.key);
    keys.add(ref.key);
    if (!wellFormed) reason = "RIFERIMENTO_DUPLICATO_O_INVALIDO";
    else if (ref.kind === "archive") {action = "PRESERVE"; reason = "ARCHIVIO_INALTERATO";}
    else if (!decision.target || ref.competitionId !== evidence.competitionId) reason = "AMBITO_O_DECISIONE_NON_VERIFICATI";
    else if (ref.seasonId !== null && !knownSeasons.has(ref.seasonId)) reason = "STAGIONE_NON_VERIFICATA";
    else if (decision.target === "currentSeason" && (
      (ref.seasonId !== null && ref.seasonId !== evidence.currentSeasonId) ||
      ref.kind === "identity" || ref.kind === "privateProfile")) {
      action = "PRESERVE"; reason = "STORICO_O_IDENTITA_CONSERVATI";
    } else if (ref.kind === "identity" || ref.kind === "privateProfile") {
      if (ref.seasonId === null && decision.target === "competitionProfile") {
        action = "REMOVE_PROFILE_INDEX"; reason = "INDICE_COMPETIZIONE";
      }
    } else if (ref.seasonId !== null) {
      switch (ref.kind) {
        case "report": case "reportVersion": action = "PROJECT_REPORT"; reason = "NOMINATIVO_NEL_TABELLINO"; break;
        case "registration": action = "REMOVE_REGISTRATION"; reason = "TESSERAMENTO_NELL_AMBITO"; break;
        case "historicalStats": action = "REMOVE_HISTORY"; reason = "STATISTICHE_NELL_AMBITO"; break;
      }
    }
    return {key:ref.key, action, reason};
  });
  return {decision, entries, needsReview: !decision.target || entries.some(r => r.action === "REVIEW"),
    productionWriteAuthorized:false as const, deletionAuthorized:false as const};
}
export type ReportProjectionInput = {
  player: {playerId: string; competitionId: string; name: string};
  match: {matchId:string; seasonId:string; competitionId:string; homeTeamId:string; awayTeamId:string;
    phase:"regularSeason"|"finalStage"};
  // From a validated, competition-scoped roster/report source.
  verifiedTeamId: string;
  verifiedRole: Role;
  report: Data;
};
/** Preserve score, vote, counters, cards, order and all other payload fields.
 * No reconciliation of legacy counters. Explicit scope and role are mandatory.
 * Returns a detached projection of the changed containers, never a write.
 */
export function projectIndividualDeletedPlayer(input: ReportProjectionInput) {
  const {player,match,verifiedTeamId:teamId,verifiedRole:role,report}=input;
  const pid=player.playerId;
  requireThat(id(pid)&&id(player.competitionId)&&typeof player.name==="string"&&player.name.trim()===player.name&&player.name.length>0, "D1_PLAYER");
  requireThat(id(match.matchId)&&id(match.seasonId)&&match.competitionId===player.competitionId&&
    ["regularSeason","finalStage"].includes(match.phase)&&id(match.homeTeamId)&&id(match.awayTeamId)&&
    match.homeTeamId!==match.awayTeamId&&[match.homeTeamId,match.awayTeamId].includes(teamId)&&roles.includes(role),"D1_SCOPE");
  requireThat(plain(report)&&report.matchId===match.matchId&&report.seasonId===match.seasonId&&
    (report.competitionId===undefined||report.competitionId===match.competitionId)&&report.status==="published"&&plain(report.data),"D1_REPORT");
  const d=report.data;
  requireThat(d.matchId===match.matchId&&["played","finished"].includes(String(d.status))&&
    count(d.homeScore)&&count(d.awayScore),"D1_REPORT_STATUS");
  requireThat(textId(d.mvpPlayerId)!==pid,"D1_AWARD");
  const home=d.homePresentPlayerIds,away=d.awayPresentPlayerIds;
  requireThat(Array.isArray(home)&&home.every(id)&&Array.isArray(away)&&away.every(id),"D1_ATTENDANCE");
  const side=teamId===match.homeTeamId?home:away,opposite=side===home?away:home;
  requireThat(side.filter(x=>x===pid).length===1&&!opposite.includes(pid),"D1_ATTENDANCE_AMBIGUOUS");
  requireThat(plain(d.performances),"D1_PERFORMANCES");
  const perf=d.performances[pid];
  requireThat(plain(perf)&&perf.playerId===pid&&textId(perf.teamId)===teamId&&["rated","sv"].includes(String(perf.status)),"D1_PERFORMANCE");
  requireThat(Object.entries(d.performances).filter(([k,v])=>k===pid||(plain(v)&&v.playerId===pid)).length===1,"D1_DUPLICATE_PERFORMANCE");
  requireThat((perf.role===undefined||perf.role===role)&&
    (perf.goalsConceded===undefined||role==="Portiere"&&count(perf.goalsConceded)),"D1_ROLE");
  requireThat(["goals","assists","yellowCards","redCards"].every(k=>count(perf[k]))&&
    (perf.directRedCards===undefined||count(perf.directRedCards))&&
    (perf.status==="sv"||typeof perf.vote==="number"&&Number.isFinite(perf.vote)),"D1_COUNTERS");
  requireThat(Array.isArray(d.goals)&&d.goals.every(plain),"D1_GOALS");
  const nonce="archived-"+createHash("sha256").update(JSON.stringify([match.competitionId,match.seasonId,match.phase,match.matchId,pid])).digest("hex");
  const temporaryId=createTemporaryLineupGuestId({teamId,guestId:nonce,name:player.name,role});
  requireThat(isArchivedMatchPlayerId(temporaryId)&&parseTemporaryLineupGuestId(temporaryId)?.name===player.name&&
    !exactRef(d,temporaryId),"D1_COLLISION");
  const goals=d.goals.map(g=>{
    const goal=g as Data;
    if(textId(goal.scorerPlayerId)!==pid&&textId(goal.assistPlayerId)!==pid)return goal;
    return {...goal,...(textId(goal.scorerPlayerId)===pid?{scorerPlayerId:temporaryId}:{}),
      ...(textId(goal.assistPlayerId)===pid?{assistPlayerId:temporaryId}:{})};
  });
  const performances:Data={...d.performances,[temporaryId]:{...perf,playerId:temporaryId}};
  delete performances[pid];
  const next={...d,homePresentPlayerIds:home.map(v=>v===pid?temporaryId:v),
    awayPresentPlayerIds:away.map(v=>v===pid?temporaryId:v),performances,goals};
  requireThat(!exactRef(next,pid),"D1_UNKNOWN_REFERENCE");
  const warnings:string[]=[];
  if(perf.goals!==d.goals.filter(g=>textId(g.scorerPlayerId)===pid&&g.type!=="ownGoal").length)warnings.push("GOL_EVENTI_DIVERSI");
  if(perf.assists!==d.goals.filter(g=>textId(g.assistPlayerId)===pid&&g.type!=="ownGoal").length)warnings.push("ASSIST_EVENTI_DIVERSI");
  return {temporaryId, projected:{...report,data:next}, warnings,
    productionWriteAuthorized:false as const, deletionAuthorized:false as const};
}
