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
function archiveReport(row:CleanupDocument, match:Data, source:Data, playerId:string, role:Role, teamId:string, temporaryId:string, contains:Contains) {
  const report=obj(row.data.data);
  requireThat(report.status==="played"||report.status==="finished","E4_REPORT_NOT_PLAYED");
  requireThat(report.mvpPlayerId!==playerId,"E4_MVP_PROTECTED");
  requireThat(scalarId(match.homeTeamId)!==scalarId(match.awayTeamId)&&[scalarId(match.homeTeamId),scalarId(match.awayTeamId)].includes(teamId),"E4_TEAM_INVALID");
  requireThat(parseTemporaryLineupGuestId(temporaryId)?.role===role,"E4_GUEST_INVALID");
  const home=report.homePresentPlayerIds,away=report.awayPresentPlayerIds;
  requireThat(Array.isArray(home)&&Array.isArray(away)&&home.every(v=>typeof v==="string")&&away.every(v=>typeof v==="string"),"E4_ATTENDANCE_INVALID");
  const side=teamId===scalarId(match.homeTeamId)?home:away;
  const other=side===home?away:home;
  requireThat(side.filter(v=>v===playerId).length===1&&!other.includes(playerId),"E4_ATTENDANCE_AMBIGUOUS");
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
  const converted=new Map<string,{temporaryId:string;role:Role;teamId:string;match:Data;seasonId:string}>();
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
    change(row,archiveReport(row,match,source,playerId,role,teamId,temporaryId,contains));
    converted.set(path,{temporaryId,role,teamId,match,seasonId:m.seasonId});
  }
  for(const r of documents){
    const parts=r.path.split("/");
    if(parts.length!==4||parts[2]!=="versions"||!["matchReports","finalStageMatchReports"].includes(parts[0])||!contains(r.data,playerId))continue;
    const c=converted.get(parts.slice(0,2).join("/"));
    requireThat(c&&r.data.matchId===parts[1]&&r.data.seasonId===c.seasonId&&obj(r.data.data).matchId===parts[1],"E4_HISTORICAL_VERSION_UNVERIFIED");
    change(r,archiveReport(r,c.match,source,playerId,c.role,c.teamId,c.temporaryId,contains));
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
    temporaryIds:[...converted.values()].map(c=>c.temporaryId),
    changes:[...changes.values()].sort((a,b)=>a.path.localeCompare(b.path)),deletionAuthorized:false as const};
}
