/** M04D3A: pure closed-lineup transformations adapted from the prior tested
 * archive format, independent of the old candidate limits or worker.
 * No writable APIs. Internal original payloads must be retained for restore.
 */
import { createHash } from "node:crypto";
type Data = Record<string,unknown>;
export type OperationalDocument = {path:string;data:Data};
type CleanupDocument = OperationalDocument;
const obj = (v:unknown):Data => v && typeof v==="object"&&!Array.isArray(v) ? v as Data : {};
const str = (v:unknown) => typeof v==="string" ? v.trim() : "";
const hash = (v:unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
function requireThat(value:unknown, code:string): asserts value { if (!value) throw new Error(code); }
type Contains = (value:unknown,id:string)=>boolean;
// Only archived administrative history, never an effective lineup or attendance.
const auditId=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,180}$/.test(v);
export function archiveLineupEdit(row:CleanupDocument,byPath:Map<string,CleanupDocument>,playerId:string,source:Data,rosterIds:Set<string>,contains:Contains){
  const d=row.data, unsupported="D3_UNSUPPORTED_REFERENCE:"+row.path;
  requireThat(/^lineupAdminEdits\/[^/]+$/.test(row.path)&&d.source==="ludi-control"&&
    auditId(d.matchId)&&auditId(d.seasonId)&&auditId(d.teamId)&&auditId(d.adminUid)&&
    (d.side==="home"||d.side==="away")&&d.createdAt!==undefined&&d.createdAt!==null,unsupported);
  const match=byPath.get("matches/"+d.matchId)?.data;
  const report=byPath.get("matchReports/"+d.matchId)?.data;
  const season=byPath.get("seasons/"+d.seasonId)?.data;
  requireThat(match&&season&&season.competitionId===source.competitionId&&match.seasonId===d.seasonId&&
    match[d.side==="home"?"homeTeamId":"awayTeamId"]===d.teamId,"D3_LINEUP_AUDIT_MATCH_UNVERIFIED");
  // A past audit cannot prove zero appearances. A closed fixture and published
  // report are required; any active lineup, request or other reference still
  // blocks independently in the ordinary reference closure below.
  requireThat(["played","finished"].includes(str(match.status)),"D3_LINEUP_AUDIT_MATCH_OPEN");
  const reportData=obj(report?.data);
  requireThat(report&&report.status==="published"&&report.matchId===d.matchId&&reportData.matchId===d.matchId&&
    (!report.seasonId||report.seasonId===d.seasonId)&&["played","finished"].includes(str(reportData.status))&&
    Array.isArray(reportData.homePresentPlayerIds)&&Array.isArray(reportData.awayPresentPlayerIds)&&
    reportData.homePresentPlayerIds.every(x=>typeof x==="string")&&reportData.awayPresentPlayerIds.every(x=>typeof x==="string"),
    "D3_LINEUP_AUDIT_REPORT_UNVERIFIED");
  const marker="archived-lineup-audit-"+hash([row.path,playerId]);
  requireThat(!contains(d,marker),"D3_LINEUP_AUDIT_COLLISION");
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
      const registered=byPath.get("seasonPlayers/"+d.seasonPlayerId)?.data;
      requireThat(rosterIds.has(d.seasonPlayerId)&&registered?.playerId===playerId&&registered.seasonId===d.seasonId&&registered.teamId===d.teamId,unsupported);
      next.seasonPlayerId=marker+"-membership";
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
export function archiveClosedLineup(row:CleanupDocument,byPath:Map<string,CleanupDocument>,playerId:string,source:Data,contains:Contains){
  const d=row.data, unsupported="D3_UNSUPPORTED_REFERENCE:"+row.path;
  const [root,docId]=row.path.split("/");
  requireThat(auditId(d.matchId)&&auditId(d.seasonId),unsupported);
  const match=byPath.get("matches/"+d.matchId)?.data;
  const season=byPath.get("seasons/"+d.seasonId)?.data;
  const report=byPath.get("matchReports/"+d.matchId)?.data, reportData=obj(report?.data);
  requireThat(match&&season&&season.competitionId===source.competitionId&&match.seasonId===d.seasonId&&
    auditId(match.homeTeamId)&&auditId(match.awayTeamId)&&match.homeTeamId!==match.awayTeamId,"D3_LINEUP_HISTORY_CONTEXT");
  requireThat(["played","finished"].includes(str(match.status)),"D3_LINEUP_HISTORY_OPEN");
  requireThat(report&&report.status==="published"&&report.matchId===d.matchId&&reportData.matchId===d.matchId&&
    (!report.seasonId||report.seasonId===d.seasonId)&&["played","finished"].includes(str(reportData.status))&&
    Array.isArray(reportData.homePresentPlayerIds)&&Array.isArray(reportData.awayPresentPlayerIds)&&
    reportData.homePresentPlayerIds.every(x=>typeof x==="string")&&reportData.awayPresentPlayerIds.every(x=>typeof x==="string"),
    "D3_LINEUP_HISTORY_REPORT");
  const checkPending=(v:Data)=>{
    requireThat(v.status==="published"&&v.pendingPlayerConfirmation==null&&v.pendingLineupEdit==null&&
      (v.pendingGoalkeeper===undefined||v.pendingGoalkeeper===null||v.pendingGoalkeeper===false)&&
      (v.pendingGoalkeeperName==null||v.pendingGoalkeeperName==="")&&
      (v.unresolvedLabels===undefined||Array.isArray(v.unresolvedLabels)&&v.unresolvedLabels.length===0),
      "D3_LINEUP_HISTORY_PENDING");
  };
  const markers:string[]=[];
  const transform=(v:Data,side:"home"|"away")=>{
    requireThat(v.teamId===match[side==="home"?"homeTeamId":"awayTeamId"],"D3_LINEUP_HISTORY_CONTEXT");
    checkPending(v);
    const ids=v.playerIds;
    requireThat(Array.isArray(ids)&&ids.every(auditId)&&new Set(ids).size===ids.length,unsupported);
    const position=ids.indexOf(playerId);
    requireThat(position>=0,unsupported);
    const direct=v.goalkeeperId;
    requireThat(direct==null||direct===""||auditId(direct),unsupported);
    const legacy=obj(v.goalkeeper);
    let legacyId:unknown=null;
    const other=(side==="home"?reportData.awayPresentPlayerIds:reportData.homePresentPlayerIds) as string[];
    requireThat(!other.includes(playerId),"D3_LINEUP_HISTORY_CONTEXT");
    if(v.goalkeeper!=null){
      requireThat(legacy.kind==="roster"||legacy.kind==="guest",unsupported);
      legacyId=legacy.kind==="roster"?legacy.playerId:legacy.guestPlayerId;
      requireThat(auditId(legacyId),unsupported);
      requireThat(!direct || direct===legacyId || (direct!==playerId && legacyId!==playerId), "D3_LINEUP_HISTORY_KEEPER");
    }
    const wasGoalkeeper=direct===playerId||legacyId===playerId;
    requireThat(legacyId!==playerId||legacy.kind==="roster",unsupported);
    const marker="archived-lineup-history-"+hash([row.path,side,playerId]);
    requireThat(!contains(d,marker),"D3_LINEUP_HISTORY_COLLISION");
    const prior=v.cleanupArchivedCallups;
    requireThat(prior===undefined||Array.isArray(prior)&&prior.every(x=>{
      const a=obj(x);return a.kind==="cleanup-lineup-history-v1"&&typeof a.ref==="string"&&
        /^archived-lineup-history-[a-f0-9]{64}$/.test(a.ref)&&typeof a.name==="string"&&a.name.trim()&&
        typeof a.positionAtArchive==="number"&&Number.isSafeInteger(a.positionAtArchive)&&a.positionAtArchive>=0&&typeof a.wasGoalkeeper==="boolean";
    }),unsupported);
    const next={...v,playerIds:ids.filter(id=>id!==playerId),
      ...(direct===playerId?{goalkeeperId:null}:{}),...(legacyId===playerId?{goalkeeper:null}:{}),
      cleanupArchivedCallups:[...(Array.isArray(prior)?prior:[]),{kind:"cleanup-lineup-history-v1",ref:marker,
        name:str(source.firstName)+" "+str(source.lastName),positionAtArchive:position,wasGoalkeeper,
        }]};
    markers.push(marker);
    return next;
  };
  let next:Data;
  if(root==="lineupRequests"){
    requireThat((d.side==="home"||d.side==="away")&&auditId(d.teamId)&&docId===d.matchId+"__"+d.teamId,"D3_LINEUP_HISTORY_CONTEXT");
    next=transform(d,d.side);
  }else{
    requireThat(root==="matchLineups"&&docId===d.matchId,"D3_LINEUP_HISTORY_CONTEXT");
    const home=obj(d.home),away=obj(d.away);
    const inHome=contains(home,playerId),inAway=contains(away,playerId);
    requireThat(inHome!==inAway,"D3_LINEUP_HISTORY_CONTEXT");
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
export function archiveRosterSuggestion(row:CleanupDocument,byPath:Map<string,CleanupDocument>,playerId:string,source:Data,rosterIds:Set<string>,contains:Contains){
  const d=row.data, unsupported="D3_UNSUPPORTED_REFERENCE:"+row.path;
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

