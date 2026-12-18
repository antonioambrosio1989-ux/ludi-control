import { createHash } from "node:crypto";
import { buildPlayerCleanupAudit, E2_COLLECTIONS, type AuditInventory } from "./PlayerCleanupReadModel";
import { createTemporaryLineupGuestId, parseTemporaryLineupGuestId } from "../match/TemporaryMatchPlayer";
import { normalizeIdentityPart } from "./lineupGuestIdentity";

type Data = Record<string,unknown>;
export type CleanupDocument = {path:string;data:Data};
export type CleanupArchiveChange = {path:string;before:Data;after:Data|null};
type Role = "Portiere"|"Difensore"|"Attaccante";
const obj = (v:unknown):Data => v && typeof v==="object"&&!Array.isArray(v) ? v as Data : {};
const str = (v:unknown) => typeof v==="string" ? v.trim() : "";
const scalarId = (v:unknown) => typeof v==="string" || typeof v==="number" ? String(v) : "";
const roleOf = (v:unknown):Role|null => v==="Portiere"||v==="Difensore"||v==="Attaccante"?v:null;
const hash = (v:unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
function requireThat(value:unknown, code:string): asserts value { if (!value) throw new Error(code); }
export const E4_MAX_CHANGES=45;
/** Conservative substring check. The demo adapter additionally supports native Firestore types. */
export function cleanupContains(value:unknown,id:string,depth=0):boolean {
  if(depth>100)throw Error("E4_DEPTH");
  if(typeof value==="string")return value.includes(id);
  if(value===null||typeof value==="number"||typeof value==="boolean")return false;
  if(Array.isArray(value))return value.some(v=>cleanupContains(v,id,depth+1));
  if(value && typeof value==="object" && (Object.getPrototypeOf(value)===Object.prototype||Object.getPrototypeOf(value)===null))
    return Object.entries(value).some(([k,v])=>k.includes(id)||cleanupContains(v,id,depth+1));
  throw Error("E4_UNSUPPORTED_VALUE");
}
type Contains = (value:unknown,id:string)=>boolean;
function registryTuple(key:string) {
  requireThat(key.startsWith("sp_"),"E4_REGISTRY_ID_INVALID");
  const raw=key.slice(3);
  const decoded:unknown=JSON.parse(Buffer.from(raw,"base64url").toString("utf8"));
  requireThat(Array.isArray(decoded)&&decoded.length===2&&decoded.every(v=>typeof v==="string")&&Buffer.from(JSON.stringify(decoded)).toString("base64url")===raw,"E4_REGISTRY_ID_INVALID");
  return decoded as [string,string];
}
// Preserve the contents of every revision, including a rated performance that
// survived removal from its attendance list. A consistent explicit presence in
// another revision of this very match is required; never create a new presence.
function verifiedPerformanceWithoutAttendance(row:CleanupDocument, match:Data, playerId:string, teamId:string, role:Role, evidence:CleanupDocument[]){
  const report=obj(row.data.data), perf=obj(obj(report.performances)[playerId]);
  const homeSide=teamId===scalarId(match.homeTeamId);
  const fields=["playerId","teamId","status","vote","goals","assists","yellowCards","redCards","directRedCards","role","goalsConceded"];
  const noEvents=(r:Data)=>Array.isArray(r.goals)&&!r.goals.some(g=>obj(g).scorerPlayerId===playerId||obj(g).assistPlayerId===playerId);
  if(role==="Portiere"||perf.status!=="rated"||typeof perf.vote!=="number"||!Number.isFinite(perf.vote)||
     perf.goals!==0||perf.assists!==0||perf.yellowCards!==0||perf.redCards!==0||
     (perf.directRedCards!==undefined&&perf.directRedCards!==0)||perf.goalsConceded!==undefined||!noEvents(report))return false;
  return evidence.some(other=>{
    if(other.path===row.path||other.data.matchId!==row.data.matchId||other.data.seasonId!==match.seasonId)return false;
    const r=obj(other.data.data);
    if(r.matchId!==report.matchId||!["played","finished"].includes(str(r.status))||r.mvpPlayerId===playerId||!noEvents(r))return false;
    const side=homeSide?r.homePresentPlayerIds:r.awayPresentPlayerIds;
    const opposite=homeSide?r.awayPresentPlayerIds:r.homePresentPlayerIds;
    if(!Array.isArray(side)||!Array.isArray(opposite)||!side.every(x=>typeof x==="string")||!opposite.every(x=>typeof x==="string")||
       side.filter(x=>x===playerId).length!==1||opposite.includes(playerId))return false;
    const candidate=obj(obj(r.performances)[playerId]);
    return fields.every(field=>Object.is(perf[field],candidate[field]));
  });
}
function archiveReport(row:CleanupDocument, match:Data, source:Data, playerId:string, role:Role, teamId:string, temporaryId:string, contains:Contains,evidence:CleanupDocument[]) {
  const report=obj(row.data.data);
  requireThat(report.status==="played"||report.status==="finished","E4_REPORT_NOT_PLAYED");
  requireThat(report.mvpPlayerId!==playerId,"E4_MVP_PROTECTED");
  requireThat(scalarId(match.homeTeamId)!==scalarId(match.awayTeamId)&&[scalarId(match.homeTeamId),scalarId(match.awayTeamId)].includes(teamId),"E4_TEAM_INVALID");
  requireThat(parseTemporaryLineupGuestId(temporaryId)?.role===role,"E4_GUEST_INVALID");
  const home=report.homePresentPlayerIds,away=report.awayPresentPlayerIds;
  requireThat(Array.isArray(home)&&Array.isArray(away)&&home.every(v=>typeof v==="string")&&away.every(v=>typeof v==="string"),"E4_ATTENDANCE_INVALID");
  const side=teamId===scalarId(match.homeTeamId)?home:away;
  const other=side===home?away:home;
  const count=side.filter(v=>v===playerId).length;
  requireThat(!other.includes(playerId)&&(count===1||count===0&&verifiedPerformanceWithoutAttendance(row,match,playerId,teamId,role,evidence)),"E4_ATTENDANCE_AMBIGUOUS");
  requireThat(!contains(row.data,temporaryId),"E4_GUEST_COLLISION");
  const performances=obj(report.performances), perf=obj(performances[playerId]);
  requireThat(perf.playerId===playerId&&scalarId(perf.teamId)===teamId&&["rated","sv"].includes(str(perf.status)),"E4_PERFORMANCE_INVALID");
  requireThat(perf.yellowCards===0&&perf.redCards===0&&(perf.directRedCards===undefined||perf.directRedCards===0),"E4_DISCIPLINE_UNVERIFIED");
  requireThat(!roleOf(perf.role)||roleOf(perf.role)===role,"E4_ROLE_CONFLICT");
  if (typeof perf.goalsConceded==="number") requireThat(role==="Portiere","E4_ROLE_CONFLICT");
  requireThat(Array.isArray(report.goals)&&report.goals.every(g=>g&&typeof g==="object"&&!Array.isArray(g)),"E4_GOALS_INVALID");
  const nextGoals=report.goals.map(g=>{
    const goal=obj(g);
    if(goal.scorerPlayerId!==playerId&&goal.assistPlayerId!==playerId)return g;
    // Own goals can reference the opposing player; preserve credited team verbatim.
    return {...goal,...(goal.scorerPlayerId===playerId?{scorerPlayerId:temporaryId}:{}),...(goal.assistPlayerId===playerId?{assistPlayerId:temporaryId}:{})};
  });
  const nextPerformances={...performances,[temporaryId]:{...perf,playerId:temporaryId}};
  delete nextPerformances[playerId];
  const next={...row.data,data:{...report,
    homePresentPlayerIds:home.map(v=>v===playerId?temporaryId:v),
    awayPresentPlayerIds:away.map(v=>v===playerId?temporaryId:v),
    performances:nextPerformances,goals:nextGoals}};
  requireThat(!contains(next,playerId),"E4_REPORT_UNKNOWN_REFERENCE");
  requireThat(parseTemporaryLineupGuestId(temporaryId)?.name===`${str(source.firstName)} ${str(source.lastName)}`,"E4_NAME_INVALID");
  return next;
}

// Only archived administrative history, never an effective lineup or attendance.
const auditId=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,180}$/.test(v);
function archiveLineupEdit(row:CleanupDocument,byPath:Map<string,CleanupDocument>,playerId:string,source:Data,rosterIds:Set<string>,contains:Contains){
  const d=row.data, unsupported="E4_UNSUPPORTED_REFERENCE:"+row.path;
  requireThat(/^lineupAdminEdits\/[^/]+$/.test(row.path)&&d.source==="ludi-control"&&
    auditId(d.matchId)&&auditId(d.seasonId)&&auditId(d.teamId)&&auditId(d.adminUid)&&
    (d.side==="home"||d.side==="away")&&d.createdAt!==undefined&&d.createdAt!==null,unsupported);
  const match=byPath.get("matches/"+d.matchId)?.data;
  const report=byPath.get("matchReports/"+d.matchId)?.data;
  const season=byPath.get("seasons/"+d.seasonId)?.data;
  requireThat(match&&season&&season.competitionId===source.competitionId&&match.seasonId===d.seasonId&&
    match[d.side==="home"?"homeTeamId":"awayTeamId"]===d.teamId,"E4_LINEUP_AUDIT_MATCH_UNVERIFIED");
  // A past audit cannot prove zero appearances. A closed fixture and published
  // report are required; any active lineup, request or other reference still
  // blocks independently in the ordinary reference closure below.
  requireThat(["played","finished"].includes(str(match.status)),"E4_LINEUP_AUDIT_MATCH_OPEN");
  const reportData=obj(report?.data);
  requireThat(report&&report.status==="published"&&report.matchId===d.matchId&&reportData.matchId===d.matchId&&
    (!report.seasonId||report.seasonId===d.seasonId)&&["played","finished"].includes(str(reportData.status))&&
    Array.isArray(reportData.homePresentPlayerIds)&&Array.isArray(reportData.awayPresentPlayerIds)&&
    reportData.homePresentPlayerIds.every(x=>typeof x==="string")&&reportData.awayPresentPlayerIds.every(x=>typeof x==="string"),
    "E4_LINEUP_AUDIT_REPORT_UNVERIFIED");
  const marker="archived-lineup-audit-"+hash([row.path,playerId]);
  requireThat(!contains(d,marker),"E4_LINEUP_AUDIT_COLLISION");
  const next={...d};
  let changed=false;
  if(d.action===undefined){
    // Admin lineup save writes the before/after ordered arrays and keeper IDs.
    for(const field of ["previousPlayerIds","nextPlayerIds"]){
      const ids=d[field];
      requireThat(Array.isArray(ids)&&ids.every(auditId)&&new Set(ids).size===ids.length,unsupported);
      if(ids.includes(playerId)){next[field]=ids.map(id=>id===playerId?marker:id);changed=true;}
    }
    for(const field of ["previousGoalkeeperId","nextGoalkeeperId"]){
      const id=d[field];
      requireThat(id===null||auditId(id),unsupported);
      if(id===playerId){next[field]=marker;changed=true;}
    }
  }else if(d.action==="approve_lineup_guest"||d.action==="register_lineup_guest"){
    // These are audit actions, not the live approvedGuestIds/playerIds arrays.
    requireThat(d.playerId===playerId&&auditId(d.guestId)&&typeof d.guestName==="string"&&d.guestName.trim(),unsupported);
    next.playerId=marker;changed=true;
    if(d.action==="register_lineup_guest"){
      requireThat(auditId(d.seasonPlayerId),unsupported);
      if(rosterIds.has(d.seasonPlayerId))next.seasonPlayerId=marker+"-membership";
    }
  }
  requireThat(changed,unsupported);
  const prior=d.cleanupArchivedLineupRefs;
  requireThat(prior===undefined||Array.isArray(prior)&&prior.every(x=>{
    const v=obj(x);return v.kind==="cleanup-lineup-audit-v1"&&typeof v.ref==="string"&&/^archived-lineup-audit-[a-f0-9]{64}$/.test(v.ref)&&typeof v.name==="string"&&v.name.trim();
  }),unsupported);
  next.cleanupArchivedLineupRefs=[...(Array.isArray(prior)?prior:[]),{kind:"cleanup-lineup-audit-v1",ref:marker,name:str(source.firstName)+" "+str(source.lastName)}];
  // Prohibit unsupported embeddings, path references, and any remaining exact
  // original identity. Preserve other players and every unrelated audit field.
  requireThat(!row.path.includes(playerId)&&!contains(next,playerId)&&
    ![...rosterIds].some(id=>row.path.includes(id)||contains(next,id)),unsupported);
  return {after:next,marker};
}

// A published historical call-up is not an appearance. Keep its identity as
// informational metadata, never as a roster/guest ID that can be selected again.
function archiveClosedLineup(row:CleanupDocument,byPath:Map<string,CleanupDocument>,playerId:string,source:Data,contains:Contains){
  const d=row.data, unsupported="E4_UNSUPPORTED_REFERENCE:"+row.path;
  const [root,docId]=row.path.split("/");
  requireThat(auditId(d.matchId)&&auditId(d.seasonId),unsupported);
  const match=byPath.get("matches/"+d.matchId)?.data;
  const season=byPath.get("seasons/"+d.seasonId)?.data;
  const report=byPath.get("matchReports/"+d.matchId)?.data, reportData=obj(report?.data);
  requireThat(match&&season&&season.competitionId===source.competitionId&&match.seasonId===d.seasonId&&
    auditId(match.homeTeamId)&&auditId(match.awayTeamId)&&match.homeTeamId!==match.awayTeamId,"E4_LINEUP_HISTORY_CONTEXT");
  requireThat(["played","finished"].includes(str(match.status)),"E4_LINEUP_HISTORY_OPEN");
  requireThat(report&&report.status==="published"&&report.matchId===d.matchId&&reportData.matchId===d.matchId&&
    (!report.seasonId||report.seasonId===d.seasonId)&&["played","finished"].includes(str(reportData.status))&&
    Array.isArray(reportData.homePresentPlayerIds)&&Array.isArray(reportData.awayPresentPlayerIds)&&
    reportData.homePresentPlayerIds.every(x=>typeof x==="string")&&reportData.awayPresentPlayerIds.every(x=>typeof x==="string"),
    "E4_LINEUP_HISTORY_REPORT");
  const checkPending=(v:Data)=>{
    requireThat(v.status==="published"&&v.pendingPlayerConfirmation==null&&v.pendingLineupEdit==null&&
      (v.pendingGoalkeeper===undefined||v.pendingGoalkeeper===null||v.pendingGoalkeeper===false)&&
      (v.pendingGoalkeeperName==null||v.pendingGoalkeeperName==="")&&
      (v.unresolvedLabels===undefined||Array.isArray(v.unresolvedLabels)&&v.unresolvedLabels.length===0),
      "E4_LINEUP_HISTORY_PENDING");
  };
  const markers:string[]=[];
  const transform=(v:Data,side:"home"|"away")=>{
    requireThat(v.teamId===match[side==="home"?"homeTeamId":"awayTeamId"],"E4_LINEUP_HISTORY_CONTEXT");
    checkPending(v);
    const ids=v.playerIds;
    requireThat(Array.isArray(ids)&&ids.every(auditId)&&new Set(ids).size===ids.length,unsupported);
    const position=ids.indexOf(playerId);
    requireThat(position>=0,unsupported);
    const direct=v.goalkeeperId;
    requireThat(direct==null||direct===""||auditId(direct),unsupported);
    const legacy=obj(v.goalkeeper);
    let legacyId:unknown=null;
    let verifiedKeeper:string|null=null;
    const present=(side==="home"?reportData.homePresentPlayerIds:reportData.awayPresentPlayerIds) as string[];
    const other=(side==="home"?reportData.awayPresentPlayerIds:reportData.homePresentPlayerIds) as string[];
    requireThat(!other.includes(playerId),"E4_LINEUP_HISTORY_CONTEXT");
    if(v.goalkeeper!=null){
      requireThat(legacy.kind==="roster"||legacy.kind==="guest",unsupported);
      legacyId=legacy.kind==="roster"?legacy.playerId:legacy.guestPlayerId;
      requireThat(auditId(legacyId),unsupported);
      if(direct&&direct!==legacyId&&(direct===playerId||legacyId===playerId)){
        // Resolve only the audited historical shape: the modern pointer refers
        // to an unused call-up, and the legacy roster keeper is independently
        // confirmed by the definitive report. No inference from current roles.
        const performances=obj(reportData.performances);
        const keeper=obj(performances[legacyId]);
        const evidence=Object.entries(performances).filter(([,p])=>{
          const perf=obj(p);
          return perf.teamId===v.teamId&&(perf.role==="Portiere"||typeof perf.goalsConceded==="number");
        });
        requireThat(direct===playerId&&legacy.kind==="roster"&&
          ids.includes(legacyId)&&present.filter(id=>id===legacyId).length===1&&!other.includes(legacyId)&&
          !contains(reportData,playerId)&&str(legacy.name)&&
          keeper.teamId===v.teamId&&(keeper.playerId===undefined||keeper.playerId===legacyId)&&
          (keeper.role===undefined||keeper.role==="Portiere")&&
          typeof keeper.goalsConceded==="number"&&Number.isSafeInteger(keeper.goalsConceded)&&keeper.goalsConceded>=0&&
          evidence.length===1&&evidence[0][0]===legacyId,"E4_LINEUP_HISTORY_KEEPER");
        verifiedKeeper=legacyId;
      }
    }
    const wasGoalkeeper=direct===playerId||legacyId===playerId;
    requireThat(legacyId!==playerId||legacy.kind==="roster",unsupported);
    const marker="archived-lineup-history-"+hash([row.path,side,playerId]);
    requireThat(!contains(d,marker),"E4_LINEUP_HISTORY_COLLISION");
    const prior=v.cleanupArchivedCallups;
    requireThat(prior===undefined||Array.isArray(prior)&&prior.every(x=>{
      const a=obj(x);return a.kind==="cleanup-lineup-history-v1"&&typeof a.ref==="string"&&
        /^archived-lineup-history-[a-f0-9]{64}$/.test(a.ref)&&typeof a.name==="string"&&a.name.trim()&&
        typeof a.positionAtArchive==="number"&&Number.isSafeInteger(a.positionAtArchive)&&a.positionAtArchive>=0&&typeof a.wasGoalkeeper==="boolean";
    }),unsupported);
    const next={...v,playerIds:ids.filter(id=>id!==playerId),
      ...(direct===playerId?{goalkeeperId:verifiedKeeper}:{}),...(legacyId===playerId?{goalkeeper:null}:{}),
      cleanupArchivedCallups:[...(Array.isArray(prior)?prior:[]),{kind:"cleanup-lineup-history-v1",ref:marker,
        name:str(source.firstName)+" "+str(source.lastName),positionAtArchive:position,wasGoalkeeper,
        ...(verifiedKeeper?{keeperResolution:"published-report"}:{})}]};
    markers.push(marker);
    return next;
  };
  let next:Data;
  if(root==="lineupRequests"){
    requireThat((d.side==="home"||d.side==="away")&&auditId(d.teamId)&&docId===d.matchId+"__"+d.teamId,"E4_LINEUP_HISTORY_CONTEXT");
    next=transform(d,d.side);
  }else{
    requireThat(root==="matchLineups"&&docId===d.matchId,"E4_LINEUP_HISTORY_CONTEXT");
    const home=obj(d.home),away=obj(d.away);
    const inHome=contains(home,playerId),inAway=contains(away,playerId);
    requireThat(inHome!==inAway,"E4_LINEUP_HISTORY_CONTEXT");
    const side=inHome?"home":"away";
    next={...d,[side]:transform(inHome?home:away,side)};
  }
  requireThat(!contains(next,playerId)&&!row.path.includes(playerId),unsupported);
  return {after:next,markers};
}

// A roster suggestion is not a roster membership. An unresolved suggestion
// linked to a removed profile is cancelled, not promoted or recreated. Finished
// suggestions keep their historical status. Actual live lineups/requests and
// active memberships remain subject to the existing independent protections.
function archiveRosterSuggestion(row:CleanupDocument,byPath:Map<string,CleanupDocument>,playerId:string,source:Data,rosterIds:Set<string>,contains:Contains){
  const d=row.data, unsupported="E4_UNSUPPORTED_REFERENCE:"+row.path;
  requireThat(auditId(d.matchId)&&auditId(d.seasonId)&&auditId(d.teamId)&&auditId(d.guestPlayerId)&&
    (d.side==="home"||d.side==="away")&&d.requestId===d.matchId+"__"+d.teamId&&
    row.path==="lineupRosterSuggestions/"+d.requestId+"__"+d.guestPlayerId&&
    str(d.name)&&["pending","approved","cancelled"].includes(str(d.status))&&
    d.cleanupArchivedSuggestion===undefined,unsupported);
  const season=byPath.get("seasons/"+d.seasonId)?.data;
  const match=byPath.get("matches/"+d.matchId)?.data;
  requireThat(season&&season.competitionId===source.competitionId&&match&&match.seasonId===d.seasonId&&
    match[d.side==="home"?"homeTeamId":"awayTeamId"]===d.teamId,unsupported);
  const membership=typeof d.seasonPlayerId==="string"&&rosterIds.has(d.seasonPlayerId);
  requireThat(d.playerId===playerId||(d.playerId==null&&membership),unsupported);
  if(membership){
    const r=byPath.get("seasonPlayers/"+d.seasonPlayerId)?.data;
    requireThat(r&&r.playerId===playerId&&r.seasonId===d.seasonId&&r.teamId===d.teamId,unsupported);
  }else requireThat(d.seasonPlayerId==null,unsupported);
  const marker="archived-lineup-suggestion-"+hash([row.path,playerId]);
  requireThat(!contains(d,marker),unsupported);
  const next={...d,
    ...(d.status==="pending"?{status:"cancelled"}:{}),
    cleanupArchivedSuggestion:{kind:"cleanup-lineup-suggestion-v1",ref:marker,
      name:str(source.firstName)+" "+str(source.lastName),previousStatus:d.status}};
  // Remove only the exact identity fields. Never change names, guest identifiers
  // or other profiles. The full original is in the existing transactional backup.
  if(d.playerId===playerId)delete (next as Data).playerId;
  if(membership)delete (next as Data).seasonPlayerId;
  requireThat(!row.path.includes(playerId)&&!contains(next,playerId)&&
    ![...rosterIds].some(id=>row.path.includes(id)||contains(next,id)),unsupported);
  return {after:next,marker};
}

// A published historical quiz is a frozen question, not a live player
// lookup. Preserve every question field and the order/cardinality of its source
// snapshot; only pseudonymize the exact source ID. Other references still block.
function quizDateMs(value:unknown):number {
  if(value instanceof Date)return value.getTime();
  if(typeof value==="string"&&/^\d{4}-\d{2}-\d{2}T/.test(value))return Date.parse(value);
  // Firestore Timestamp (native in the preview and maintenance inventories).
  if(value&&typeof value==="object"&&"toMillis" in value&&typeof value.toMillis==="function"){
    const ms:unknown=value.toMillis();return typeof ms==="number"?ms:NaN;
  }
  return NaN;
}
function archiveQuizSource(row:CleanupDocument,byPath:Map<string,CleanupDocument>,playerId:string,contains:Contains){
  const parts=row.path.split("/"),d=row.data,unsupported="E4_UNSUPPORTED_REFERENCE:"+row.path;
  const week=byPath.get(parts.slice(0,2).join("/"))?.data;
  requireThat(week&&["published","closed"].includes(str(week.status)),unsupported);
  const start=quizDateMs(week.startsAt),end=quizDateMs(week.endsAt);
  requireThat(Number.isFinite(start)&&Number.isFinite(end)&&start<end&&end<=Date.now(),unsupported);
  requireThat(d.id===parts[3]&&d.kind==="multiple_choice"&&d.challengeType==="stats_challenge"&&
    ["goals","assists","mvp","appearances","average_vote","clean_sheets"].includes(str(d.questionFamily))&&
    typeof d.prompt==="string"&&Array.isArray(d.answers)&&d.answers.length>=2&&d.answers.every(v=>typeof v==="string")&&
    typeof d.correctAnswerIndex==="number"&&Number.isInteger(d.correctAnswerIndex)&&d.correctAnswerIndex>=0&&d.correctAnswerIndex<d.answers.length&&
    typeof d.explanation==="string"&&typeof d.fingerprint==="string"&&typeof d.points==="number"&&Number.isFinite(d.points),unsupported);
  const snapshot=obj(d.sourceSnapshot),ids=snapshot.playerIds;
  requireThat(Array.isArray(ids)&&ids.every(id=>typeof id==="string"&&id.length>0)&&ids.includes(playerId),unsupported);
  const marker="archived-quiz-source-"+hash([row.path,playerId]);
  requireThat(!contains(d,marker),unsupported);
  const next={...d,sourceSnapshot:{...snapshot,playerIds:ids.map(id=>id===playerId?marker:id)}};
  requireThat(!row.path.includes(playerId)&&!contains(next,playerId),unsupported);
  return {after:next,marker};
}

/** Pure plan: no writes, no authorization, unknown references block instead of being removed. */
export function planPlayerCleanupArchive(documents:CleanupDocument[],competitionId:string,playerId:string,contains:Contains=cleanupContains) {
  requireThat(/^[A-Za-z0-9_-]{1,180}$/.test(playerId)&&competitionId,"E4_ID_INVALID");
  const byPath=new Map(documents.map(d=>[d.path,d]));
  requireThat(byPath.size===documents.length,"E4_DUPLICATE_PATH");
  const inventory:AuditInventory=Object.fromEntries([...E2_COLLECTIONS,"reportVersions"].map(k=>[k,[]]));
  for(const row of documents){
    const p=row.path.split("/");
    if(p.length===2&&inventory[p[0]]&&p[0]!=="reportVersions")inventory[p[0]].push({id:p[1],data:row.data});
    if(p.length===4&&["matchReports","finalStageMatchReports"].includes(p[0])&&p[2]==="versions")inventory.reportVersions.push({id:row.path,data:row.data});
  }
  const audit=buildPlayerCleanupAudit(inventory,competitionId);
  const entry=audit.entries.find(e=>e.playerId===playerId);
  requireThat(entry?.category==="candidate"&&entry.eligibleForReview&&entry.upperAppearances<=5&&entry.reasons.length===0&&entry.reviewReasons.length===0,"E4_NOT_ELIGIBLE");
  const pPath="players/"+playerId,privatePath="playerPrivateProfiles/"+playerId;
  const profile=byPath.get(pPath);
  requireThat(profile&&str(profile.data.firstName)&&str(profile.data.lastName),"E4_PROFILE_INVALID");
  const source=profile.data;
  const changes=new Map<string,CleanupArchiveChange>();
  const change=(row:CleanupDocument,after:Data|null)=>{changes.set(row.path,{path:row.path,before:row.data,after});};
  change(profile,null);
  const privateDoc=byPath.get(privatePath);
  if(privateDoc)change(privateDoc,null);
  const seasons=new Map(inventory.seasons.map(s=>[s.id,s.data]));
  const memberships=inventory.seasonPlayers.filter(r=>r.data.playerId===playerId);
  const rosterIds=new Set(memberships.map(r=>r.id));
  const rosterSeasons=new Set<string>();
  for(const r of memberships){
    const season=str(r.data.seasonId),s=seasons.get(season),status=str(r.data.status);
    requireThat(s&&["draft","active","completed"].includes(str(s.status))&&str(r.data.teamId)&&roleOf(r.data.role),"E4_ROSTER_INVALID");
    requireThat(["inactive","withdrawn","transferred"].includes(status)||s.status==="completed"&&status==="active","E4_ACTIVE_ROSTER");
    requireThat(!rosterSeasons.has(season),"E4_ROSTER_DUPLICATE");
    rosterSeasons.add(season);
    change(byPath.get("seasonPlayers/"+r.id)!,null);
  }
  // Existing registry rows must point to the exact inactive/closed membership.
  for(const r of inventory.seasonPlayerKeys){
    const [sid,pid]=registryTuple(r.id);
    if(pid!==playerId&&r.data.playerId!==playerId)continue;
    const membership=memberships.find(m=>m.id===r.data.seasonPlayerId);
    requireThat(pid===playerId&&r.data.playerId===playerId&&r.data.seasonId===sid&&membership?.data.seasonId===sid,"E4_REGISTRY_CONFLICT");
    change(byPath.get("seasonPlayerKeys/"+r.id)!,null);
  }
  for(const r of inventory.playerIdentityKeys){
    if(r.data.playerId!==playerId)continue;
    const birth=r.data.birthYear;
    requireThat(r.data.competitionId===competitionId&&typeof r.data.firstName==="string"&&typeof r.data.lastName==="string"&&
      (birth===null||typeof birth==="number"&&Number.isInteger(birth))&&
      normalizeIdentityPart(r.data.firstName)===normalizeIdentityPart(str(source.firstName))&&normalizeIdentityPart(r.data.lastName)===normalizeIdentityPart(str(source.lastName))&&
      r.id===hash([competitionId,normalizeIdentityPart(r.data.firstName),normalizeIdentityPart(r.data.lastName),birth]),"E4_IDENTITY_KEY_CONFLICT");
    change(byPath.get("playerIdentityKeys/"+r.id)!,null);
  }
  const converted=new Map<string,{temporaryId:string;role:Role;teamId:string;match:Data;seasonId:string;evidence:CleanupDocument[]}>();
  const revisions=new Map<string,CleanupDocument[]>();
  for(const r of documents){
    const p=r.path.split("/");
    if((p.length===2||p.length===4&&p[2]==="versions")&&["matchReports","finalStageMatchReports"].includes(p[0])){
      const key=p.slice(0,2).join("/");const list=revisions.get(key)??[];list.push(r);revisions.set(key,list);
    }
  }
  for(const m of entry.matches){
    const root=m.phase==="regularSeason"?"matchReports":"finalStageMatchReports";
    const matchRoot=m.phase==="regularSeason"?"matches":"finalStageMatches";
    const path=root+"/"+m.matchId,row=byPath.get(path),match=byPath.get(matchRoot+"/"+m.matchId)?.data;
    requireThat(row&&match&&row.data.status==="published"&&row.data.matchId===m.matchId&&match.seasonId===m.seasonId&&["played","finished"].includes(str(match.status)),"E4_REPORT_OR_MATCH_INVALID");
    const report=obj(row.data.data),perf=obj(obj(report.performances)[playerId]),teamId=scalarId(perf.teamId);
    requireThat(report.matchId===m.matchId&&(!row.data.seasonId||row.data.seasonId===m.seasonId)&&teamId,"E4_REPORT_OR_MATCH_INVALID");
    const rosterRole=memberships.find(r=>r.data.seasonId===m.seasonId&&r.data.teamId===teamId)?.data.role;
    const evidence=[roleOf(rosterRole),roleOf(perf.role),typeof perf.goalsConceded==="number"?"Portiere":null].filter((r):r is Role=>r!==null);
    requireThat(evidence.length&&new Set(evidence).size===1,"E4_ROLE_UNVERIFIED");
    const role=evidence[0];
    const temporaryId=createTemporaryLineupGuestId({teamId,guestId:"archived-"+hash([m.phase,m.matchId,playerId]),name:`${str(source.firstName)} ${str(source.lastName)}`,role});
    const attendanceEvidence=revisions.get(path)??[];
    change(row,archiveReport(row,match,source,playerId,role,teamId,temporaryId,contains,attendanceEvidence));
    converted.set(path,{temporaryId,role,teamId,match,seasonId:m.seasonId,evidence:attendanceEvidence});
  }
  for(const r of documents){
    const parts=r.path.split("/");
    if(parts.length!==4||parts[2]!=="versions"||!["matchReports","finalStageMatchReports"].includes(parts[0])||!contains(r.data,playerId))continue;
    const c=converted.get(parts.slice(0,2).join("/"));
    requireThat(c&&r.data.matchId===parts[1]&&r.data.seasonId===c.seasonId&&obj(r.data.data).matchId===parts[1],"E4_HISTORICAL_VERSION_UNVERIFIED");
    change(r,archiveReport(r,c.match,source,playerId,c.role,c.teamId,c.temporaryId,contains,c.evidence));
  }
  const archivedAuditIds:string[]=[];
  for(const r of documents){
    if(!/^lineupAdminEdits\/[^/]+$/.test(r.path))continue;
    if(!contains(r.data,playerId)&&![...rosterIds].some(id=>contains(r.data,id)))continue;
    const archived=archiveLineupEdit(r,byPath,playerId,source,rosterIds,contains);
    change(r,archived.after);archivedAuditIds.push(archived.marker);
  }
  for(const r of documents){
    if(!/^(lineupRequests|matchLineups)\/[^/]+$/.test(r.path)||!contains(r.data,playerId))continue;
    const archived=archiveClosedLineup(r,byPath,playerId,source,contains);
    change(r,archived.after);archivedAuditIds.push(...archived.markers);
  }
  for(const r of documents){
    if(!/^lineupRosterSuggestions\/[^/]+$/.test(r.path))continue;
    if(!contains(r.data,playerId)&&![...rosterIds].some(id=>contains(r.data,id)))continue;
    const archived=archiveRosterSuggestion(r,byPath,playerId,source,rosterIds,contains);
    change(r,archived.after);archivedAuditIds.push(archived.marker);
  }
  for(const r of documents){
    if(!/^gamesQuizWeeks\/[^/]+\/questions\/[^/]+$/.test(r.path)||!contains(r.data,playerId))continue;
    const archived=archiveQuizSource(r,byPath,playerId,contains);
    change(r,archived.after);archivedAuditIds.push(archived.marker);
  }
  // Reference closure: no unsupported original-ID references, no references to removed roster/key IDs.
  // Some records (discipline, lineups, games, communications, unknown nested collections) intentionally block E4.
  const auxiliaryIds=[...rosterIds,...[...changes.keys()].filter(k=>k.startsWith("seasonPlayerKeys/")||k.startsWith("playerIdentityKeys/")).map(k=>k.split("/")[1])];
  for(const r of documents){
    const planned=changes.get(r.path);
    if(planned?.after===null)continue;
    const remaining=planned?.after??r.data;
    const relevant=r.path.includes(playerId)||contains(remaining,playerId)||auxiliaryIds.some(id=>r.path.includes(id)||contains(remaining,id));
    requireThat(!relevant,"E4_UNSUPPORTED_REFERENCE:"+r.path);
  }
  requireThat(changes.size<=E4_MAX_CHANGES,"E4_CHANGE_LIMIT");
  return {playerId,competitionId,appearances:entry.knownAppearances,convertedReports:converted.size,
    temporaryIds:[...[...converted.values()].map(c=>c.temporaryId),...archivedAuditIds],
    changes:[...changes.values()].sort((a,b)=>a.path.localeCompare(b.path)),deletionAuthorized:false as const};
}
