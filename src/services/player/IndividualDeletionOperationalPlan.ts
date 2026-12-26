import {INDIVIDUAL_SEASON_TOMBSTONE_ROOT,isIndividualSeasonDeletionTombstone} from "./IndividualDeletionTombstone";
/** M04D3A: partial operational plan, server-only and read-only.
 * Documents must come from the same immutable, server-trusted inventory as M04D2.
 * This is not a full reference-closure proof, archive, or authorization boundary.
 */
import { planIndividualDeletionRegistry, type DeletionRegistryInventory, type RegistryChange } from "./IndividualDeletionRegistryPlan";
import type { IndividualDeletionEvidence, DeletionMode } from "./IndividualPlayerDeletionPolicy";
import { archiveClosedLineup, archiveLineupEdit, archiveRosterSuggestion, type OperationalDocument } from "./IndividualDeletionLineupProjection";

import { verifiedTransferIds, isDisciplineRoot, validateFrozenDiscipline, projectClosedQuiz } from "./IndividualDeletionSportingReferences";

import { verifyFrozenVoting } from "./IndividualDeletionVotingReferences";

type Data=Record<string,unknown>;
const validId=(x:unknown):x is string=>typeof x==="string"&&x.length>0&&x.trim()===x&&!x.includes("/")&&x!=="."&&x!=="..";
const plain=(v:unknown):v is Data=>!!v&&typeof v==="object"&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null);
const validPath=(v:unknown):v is string=>typeof v==="string"&&v.split("/").length%2===0&&v.split("/").every(validId);
const contains=(v:unknown,id:string,depth=0):boolean=>{
  if(depth>100)throw Error("D3_DEPTH");
  if(typeof v==="string")return v.includes(id);
  if(typeof v==="number")return String(v)===id;
  if(v===null||v===undefined||typeof v==="boolean")return false;
  if(Array.isArray(v))return v.some(x=>contains(x,id,depth+1));
  // JSON-like internal snapshot; native Firestore types require a lossless adapter.
  if(!plain(v))throw Error("D3_UNSUPPORTED_PAYLOAD");
  return Object.entries(v).some(([k,x])=>k.includes(id)||contains(x,id,depth+1));
};
export const M04D3_OPERATIONAL_COLLECTIONS=[
  "matches","finalStageMatches","matchReports","finalStageMatchReports","matchReportDrafts",
  "matchLineups","lineupRequests","lineupAdminEdits","lineupRosterSuggestions","lineupMessageSelections",
  "disciplinaryRecords","disciplinarySuspensions","seasonTransfers","officialCommunications","finalStageOfficialCommunications",
  "gamesVotingPolls","gamesBuildXiSubmissions","matchPolls","gamesQuizQuestions","gamesQuizWeeks",
  "fantasyPlayers","fantasyPlayerScores","fantasyTeams","fantasyFormations","fantasyPlayerPools","fantasySeasons","fantasyTeamScores","fantasyMatchweeks","fantasyStandings","fantasyTeamUniquenessLocks",
  "matchweekAwards","mvps","hallOfFame","hallOfChampions","bestOfTheMonth","ludiStudioGeneratedAssets",
  "playerMergeTombstones","playerMergeAudits","playerMergeRecoveryAudits","playerSplitAudits","playerCleanupFinalAudits",
  "playerMergeBackupDocuments",INDIVIDUAL_SEASON_TOMBSTONE_ROOT
] as const;
export type OperationalSnapshot={
  documents:readonly OperationalDocument[];
  // A later adapter must verify actual collection coverage, including nested groups.
  coveredCollections:readonly string[];
  completeWithinKnownCollections:boolean;
  unresolved:readonly string[];
  observedAtMs?:number;
};
type ReviewEntry={path:string;reason:string};
type Entry={path:string;action:"PRESERVE_ARCHIVE"|"PRESERVE_HISTORY"|"DEFER_REPORT_D1"|"PROJECT_LINEUP"|"PRESERVE_SPORTING_RECORD"|"ARCHIVE_TRANSFER"|"PROJECT_QUIZ"|"PRESERVE_VOTING_RECORD";reason:string};
const archivePath=(p:string)=>/^(playerMergeAudits|playerMergeRecoveryAudits|playerSplitAudits|playerCleanupFinalAudits|playerMergeBackupDocuments)\/[^/]+$/.test(p)||
  /^playerCleanup(?:Final|E4Demo|E7Demo)Audits\/[^/]+\/backups\/[^/]+$/.test(p);
const reportPath=(p:string)=>/^(matchReports|finalStageMatchReports)\/[^/]+(?:\/versions\/[^/]+)?$/.test(p);
const lineups=new Set(["lineupRequests","matchLineups","lineupAdminEdits","lineupRosterSuggestions"]);

export function planIndividualDeletionOperations(
  evidence:IndividualDeletionEvidence,mode:DeletionMode,registry:DeletionRegistryInventory,snapshot:OperationalSnapshot
){
  const base=planIndividualDeletionRegistry(evidence,mode,registry);
  const review:ReviewEntry[]=[];
  const entries:Entry[]=[];
  const changes:RegistryChange[]=[];
  const result=(status:"PARTIAL_PLAN"|"REVIEW"|"BLOCKED")=>({
    decision:base.decision,status,entries,review,changes:status==="PARTIAL_PLAN"?changes.sort((a,b)=>a.path.localeCompare(b.path)):[],
    // M04D2 is checked again, but its writes are not part of this sub-plan.
    registryIssues:base.issues,registryWarnings:base.warnings,
    retainedSportingReferencesRequireReaderVerification:true as const,
    productionWriteAuthorized:false as const,deletionAuthorized:false as const,internalOnly:true as const
  });
  if(base.status!=="PARTIAL_PLAN")return result(base.status);
  if(!snapshot||snapshot.completeWithinKnownCollections!==true||!Array.isArray(snapshot.documents)||
     !Array.isArray(snapshot.coveredCollections)||!Array.isArray(snapshot.unresolved)||
     snapshot.unresolved.length||M04D3_OPERATIONAL_COLLECTIONS.some(k=>!snapshot.coveredCollections.includes(k))){
    review.push({path:"",reason:"INVENTARIO_OPERATIVO_INCOMPLETO"});return result("REVIEW");
  }
  const byPath=new Map<string,OperationalDocument>();
  // Registry paths come from actual M04D2 inventory, not caller-supplied aliases.
  const source=registry.players.find(r=>r.id===evidence.playerId)!.data;
  for(const [k,rows] of Object.entries(registry))for(const r of rows){
    const path=k==="teamEntries"||k==="withdrawalRegistrations"?r.id:k+"/"+r.id;
    byPath.set(path,{path,data:r.data});
  }
  for(const r of snapshot.documents){
    if(!r||!validPath(r.path)||!plain(r.data)||byPath.has(r.path)){
      review.push({path:"",reason:"DOCUMENTO_DUPLICATO_O_INVALIDO"});return result("REVIEW");
    }
    byPath.set(r.path,r);
  }
  const pid=evidence.playerId,cid=evidence.competitionId;
  const full=base.decision.target==="competitionProfile";
  const removedIds=new Set(base.changes.filter(c=>c.after===null&&/^(seasonPlayers|finalStagePlayers|seasonPlayerKeys|playerIdentityKeys)\//.test(c.path)).map(c=>c.path.split("/")[1]));
  const regularIds=new Set(base.changes.filter(c=>c.after===null&&c.path.startsWith("seasonPlayers/")).map(c=>c.path.split("/")[1]));
  const aliases=[pid,...removedIds];
  const seasons=new Map(registry.seasons.map(s=>[s.id,s.data]));
  const career=new Set(evidence.seasons.filter(s=>s.hasReferences).map(s=>s.seasonId));
  function scope(row:OperationalDocument){
    const d=row.data,parts=row.path.split("/"),root=parts[0],sids=new Set<unknown>(),cs=new Set<unknown>();
    const add=(x:Data|undefined)=>{
      if(x?.seasonId!==undefined)sids.add(x.seasonId);
      if(x?.competitionId!==undefined)cs.add(x.competitionId);
      if(x?.competitionIds!==undefined){
        if(!Array.isArray(x.competitionIds))cs.add(null);
        else for(const c of x.competitionIds)cs.add(c);
      }
    };
    add(d);
    if(plain(d.data))add(d.data);
    if(root==="gamesQuizWeeks"&&parts.length===4&&parts[2]==="questions"&&plain(d.sourceSnapshot)){
      add(d.sourceSnapshot);
      if(Array.isArray(d.sourceSnapshot.seasonIds))for(const sid of d.sourceSnapshot.seasonIds)sids.add(sid);
      else sids.add(null);
    }
    if(root==="gamesBuildXiSubmissions"&&validId(d.votingId))add(byPath.get("gamesVotingPolls/"+d.votingId)?.data);
    if(root.startsWith("fantasy")){
      const f=root==="fantasySeasons"?d:validId(d.fantasySeasonId)?byPath.get("fantasySeasons/"+d.fantasySeasonId)?.data:undefined;
      if(f){add(f);if(f.sportSeasonId!==undefined)sids.add(f.sportSeasonId);}
    }
    if(root==="seasonTransfers"&&d.competitionSlug!==undefined)cs.add(d.competitionSlug);
    const mid=d.matchId??(plain(d.data)?d.data.matchId:undefined)??(reportPath(row.path)||root==="matchLineups"?parts[1]:undefined);
    if(mid!==undefined){
      if(!validId(mid))return null;
      const regular=byPath.get("matches/"+mid)?.data,final=byPath.get("finalStageMatches/"+mid)?.data;
      if(root==="finalStageMatchReports"){if(!final)return null;add(final);}
      else if(root==="matchReports"||lineups.has(root)){if(!regular)return null;add(regular);}
      else {if(!!regular===!!final)return null;add(regular??final);}
    }
    for(const sid of sids){
      if(!validId(sid)||!seasons.has(sid))return null;
      cs.add(seasons.get(sid)!.competitionId);
    }
    if(sids.size!==1||cs.size!==1||![...sids].every(validId)||![...cs].every(validId))return null;
    return {seasonId:[...sids][0] as string,competitionId:[...cs][0] as string};
  }
  let approvedTransfers=new Set<string>();
  try{
    const rosters=registry.seasonPlayers.filter(r=>regularIds.has(r.id));
    const transfers=snapshot.documents.filter(r=>{
      if(!r.path.startsWith("seasonTransfers/"))return false;
      if(r.data.playerId!==pid&&!regularIds.has(String(r.data.seasonPlayerId)))return false;
      const s=scope(r);
      if(!full&&s?.competitionId===cid&&s.seasonId!==evidence.currentSeasonId&&!regularIds.has(String(r.data.seasonPlayerId)))return false;
      if(r.path.split("/").length!==2)throw Error("D3B_TRANSFER_PATH");
      return true;
    }).map(r=>({id:r.path.split("/")[1],data:r.data}));
    approvedTransfers=verifiedTransferIds(rosters,transfers,pid,cid);
  }catch{review.push({path:"",reason:"D3B_TRANSFER_CHAIN"});}
  // Ballot option IDs can differ from the real player ID. Verify all ballots
  // of a touched poll together before considering any retained-reference exception.
  const frozenVoting=new Set<string>();
  for(const row of snapshot.documents){
    if(row.path.split("/")[0]!=="gamesVotingPolls")continue;
    try{
      if(!aliases.some(id=>contains(row.data,id)||row.path.includes(id)))continue;
      const s=scope(row);
      if(!s||s.competitionId!==cid||!career.has(s.seasonId))throw Error("D3C_VOTING_SCOPE");
      for(const path of verifyFrozenVoting(row,s.seasonId,cid,pid,aliases,byPath,snapshot.observedAtMs,contains))frozenVoting.add(path);
    }catch(err){
      review.push({path:row.path,reason:err instanceof Error&&/^D3C_[A-Z_]+$/.test(err.message)?err.message:"D3C_VOTING_RESULT_REVIEW"});
    }
  }
  // Orphan ballots may reference opaque option IDs that contain no player ID.
  for(const row of snapshot.documents){
    if(row.path.split("/")[0]!=="gamesBuildXiSubmissions")continue;
    const poll=validId(row.data.votingId)?byPath.get("gamesVotingPolls/"+row.data.votingId):undefined;
    const s=scope(row);
    if(!poll&&(!s||(s.competitionId===cid&&career.has(s.seasonId))))
      review.push({path:row.path,reason:"D3C_BALLOT_POLL_MISSING"});
  }
  // Fantasy pool codes are derived from names/year/season, not authoritative
  // player IDs. A zero direct-reference scan is not sufficient. In the absence
  // of a proven identity bridge, defer all material Fantasy records in scope.
  // Never delete a Fantasy team, score or selection automatically.
  for(const row of snapshot.documents){
    const root=row.path.split("/")[0];
    if(!root.startsWith("fantasy")||root==="fantasySeasons")continue;
    const s=scope(row);
    if(!s||(s.competitionId===cid&&career.has(s.seasonId)&&(full||s.seasonId===evidence.currentSeasonId)))
      review.push({path:row.path,reason:"D3C_FANTASY_IDENTITY_BRIDGE_REQUIRED"});
  }
  for(const row of snapshot.documents){
    if(row.path.startsWith(INDIVIDUAL_SEASON_TOMBSTONE_ROOT+"/")){
      const d=row.data;
      if(!isIndividualSeasonDeletionTombstone(row.path,d)||seasons.get(d.seasonId)?.competitionId!==d.competitionId||
         [...registry.seasonPlayers,...registry.finalStagePlayers,...registry.historicalPlayerSeasonStats,...registry.seasonPlayerKeys].some(x=>x.data.seasonId===d.seasonId&&x.data.playerId===d.playerId)||
         d.playerId===pid&&(d.competitionId!==cid||!full&&d.seasonId===evidence.currentSeasonId)){
        review.push({path:row.path,reason:"MARCATORE_STAGIONALE_NON_COERENTE"});
      }else entries.push({path:row.path,action:"PRESERVE_ARCHIVE",reason:"MARCATORE_STAGIONALE_INALTERATO"});
      continue;
    }
    if(frozenVoting.has(row.path)){
      const s=scope(row);
      if(!s||s.competitionId!==cid||!career.has(s.seasonId))review.push({path:row.path,reason:"D3C_VOTING_SCOPE"});
      else entries.push({path:row.path,action:"PRESERVE_VOTING_RECORD",reason:"VOTAZIONE_CONCLUSA_RISULTATO_VERIFICATO_INALTERATO"});
      continue;
    }
    let relevant:boolean,removedAlias:boolean;
    try {
      relevant=aliases.some(id=>row.path.includes(id)||contains(row.data,id));
      removedAlias=[...removedIds].some(id=>row.path.includes(id)||contains(row.data,id));
    } catch {review.push({path:row.path,reason:"PAYLOAD_NON_SCANSIONABILE"});continue;}
    if(!relevant)continue;
    const root=row.path.split("/")[0];
    if(archivePath(row.path)){
      entries.push({path:row.path,action:"PRESERVE_ARCHIVE",reason:"ARCHIVIO_ORIGINALE_INALTERATO"});continue;
    }
    const s=scope(row);
    if(!s||s.competitionId!==cid||!career.has(s.seasonId)){
      review.push({path:row.path,reason:"AMBITO_OPERATIVO_NON_VERIFICATO"});continue;
    }
    if(!full&&s.seasonId!==evidence.currentSeasonId){
      if(removedAlias)review.push({path:row.path,reason:"ALIAS_CORRENTE_IN_STORICO"});
      else entries.push({path:row.path,action:"PRESERVE_HISTORY",reason:"STAGIONE_STORICA_INALTERATA"});
      continue;
    }
    if(reportPath(row.path)){
      if(removedAlias||row.path.includes(pid))review.push({path:row.path,reason:"RIFERIMENTO_TABELLINO_NON_STANDARD"});
      else entries.push({path:row.path,action:"DEFER_REPORT_D1",reason:"PROIEZIONE_TABELLINO_DA_INTEGRARE"});
      continue;
    }
    if(lineups.has(root)&&row.path.split("/").length===2){
      try{
        if(root==="lineupRosterSuggestions"){
          const mid=row.data.matchId;
          const match=validId(mid)?byPath.get("matches/"+mid)?.data:undefined;
          const report=validId(mid)?byPath.get("matchReports/"+mid)?.data:undefined;
          if(!match||!["played","finished"].includes(String(match.status))||!report||report.status!=="published"||
            report.matchId!==mid||report.seasonId!==s.seasonId||!plain(report.data)||
            report.data.matchId!==mid||!["played","finished"].includes(String(report.data.status)))throw Error("D3_SUGGERIMENTO_GARA_APERTA");
        }
        const projected=root==="lineupAdminEdits"?archiveLineupEdit(row,byPath,pid,source,regularIds,contains):
          root==="lineupRosterSuggestions"?archiveRosterSuggestion(row,byPath,pid,source,regularIds,contains):
          archiveClosedLineup(row,byPath,pid,source,contains);
        if(aliases.some(id=>row.path.includes(id)||contains(projected.after,id)))throw Error("D3_RIFERIMENTO_RESIDUO");
        changes.push({path:row.path,before:row.data,after:projected.after});
        entries.push({path:row.path,action:"PROJECT_LINEUP",reason:"NOMINATIVO_STORICO_CONSERVATO"});
      }catch(err){
        // No raw payload or error message containing a document path is exported.
        const reason=err instanceof Error&&/^D3_[A-Z_]+$/.test(err.message)?err.message:"FORMAZIONE_DA_VERIFICARE";
        review.push({path:row.path,reason});
      }
      continue;
    }
    if(root==="seasonTransfers"||isDisciplineRoot(root)||root==="gamesQuizWeeks"){
      try{
        if(root==="seasonTransfers"){
          if(row.path.split("/").length!==2||!approvedTransfers.has(row.path.split("/")[1])||row.data.playerId!==pid)throw Error("D3B_TRANSFER_CHAIN");
          changes.push({path:row.path,before:row.data,after:null});
          entries.push({path:row.path,action:"ARCHIVE_TRANSFER",reason:"CATENA_RICONCILIATA_BACKUP_OBBLIGATORIO"});
        }else if(isDisciplineRoot(root)){
          if(removedAlias)throw Error("D3B_DISCIPLINE_UNKNOWN_REF");
          validateFrozenDiscipline(row,s.seasonId,pid,byPath,contains);
          entries.push({path:row.path,action:"PRESERVE_SPORTING_RECORD",reason:"DOCUMENTO_SPORTIVO_CONCLUSO_INALTERATO"});
        }else{
          if(removedAlias)throw Error("D3B_QUIZ_UNKNOWN_REF");
          const after=projectClosedQuiz(row,pid,s.seasonId,cid,byPath,snapshot.observedAtMs,contains);
          if(aliases.some(id=>contains(after,id)||row.path.includes(id)))throw Error("D3B_QUIZ_UNKNOWN_REF");
          changes.push({path:row.path,before:row.data,after});
          entries.push({path:row.path,action:"PROJECT_QUIZ",reason:"QUIZ_CONCLUSO_RISPOSTE_INALTERATE"});
        }
      }catch(err){
        review.push({path:row.path,reason:err instanceof Error&&/^D3B_[A-Z_]+$/.test(err.message)?err.message:"RIFERIMENTO_SPORTIVO_DA_VERIFICARE"});
      }
      continue;
    }
    const reason=root==="disciplinaryRecords"||root==="disciplinarySuspensions"?"DISCIPLINA_DA_RICONCILIARE":
      root==="seasonTransfers"?"TRASFERIMENTO_DA_RICONCILIARE":
      root.startsWith("fantasy")?"FANTASY_DA_RICONCILIARE":
      /^(games|matchPolls)/.test(root)?"GIOCO_O_VOTAZIONE_DA_RICONCILIARE":
      "RIFERIMENTO_OPERATIVO_NON_GESTITO";
    review.push({path:row.path,reason});
  }
  return result(review.length?"REVIEW":"PARTIAL_PLAN");
}
