/** M04D4: integrated, in-memory proposal ONLY. No Firestore SDK or writes.
 * A digest is an integrity aid, never authorization. Before-images contain
 * private data; this module and all returned objects are server-internal.
 */
import {createHash} from "node:crypto";
import {planIndividualDeletionRegistry,type DeletionRegistryInventory,type RegistryChange} from "./IndividualDeletionRegistryPlan";
import {planIndividualDeletionOperations,M04D3_OPERATIONAL_COLLECTIONS,type OperationalSnapshot} from "./IndividualDeletionOperationalPlan";
import {projectIndividualDeletedPlayer} from "./IndividualDeletionProjection";
import type {IndividualDeletionEvidence,DeletionMode} from "./IndividualPlayerDeletionPolicy";

type Data=Record<string,unknown>;
type Role="Portiere"|"Difensore"|"Attaccante";
const plain=(v:unknown):v is Data=>!!v&&typeof v==="object"&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null);
const id=(v:unknown):v is string=>typeof v==="string"&&v.length>0&&v===v.trim()&&!v.includes("/");
const date=(v:unknown):v is string=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+"T12:00:00Z"))&&new Date(v+"T12:00:00Z").toISOString().slice(0,10)===v;
const role=(v:unknown):v is Role=>v==="Portiere"||v==="Difensore"||v==="Attaccante";
const positive=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>0;
function check(v:unknown,code:string):asserts v{if(!v)throw Error(code);}
function canonical(v:unknown,depth=0):string{
  check(depth<100,"D4_PAYLOAD_DEPTH");
  if(v===null||typeof v==="boolean"||typeof v==="string")return JSON.stringify(v);
  if(typeof v==="number"){check(Number.isFinite(v)&&!Object.is(v,-0),"D4_NUMBER");return JSON.stringify(v);}
  if(Array.isArray(v)){check(Object.keys(v).length===v.length,"D4_ARRAY");return "["+v.map(x=>canonical(x,depth+1)).join(",")+"]";}
  check(plain(v),"D4_NATIVE_OR_UNSUPPORTED_PAYLOAD");
  return "{"+Object.keys(v).sort().map(k=>JSON.stringify(k)+":"+canonical(v[k],depth+1)).join(",")+"}";
}
function contains(v:unknown,alias:string):boolean{
  if(typeof v==="string")return v.includes(alias);
  if(typeof v==="number")return String(v)===alias;
  if(Array.isArray(v))return v.some(x=>contains(x,alias));
  return plain(v)&&Object.entries(v).some(([k,x])=>k.includes(alias)||contains(x,alias));
}
export const M04D4_REQUIRED_COLLECTIONS=[...M04D3_OPERATIONAL_COLLECTIONS,
  "versions","backups","questions","votes","matchPublicationJobs","matchPublicationLocks",
  "gamesQuizAttempts","news","photos","notificationDispatches","lineupSuggestionPushDeliveries"
] as const;
const preserved=new Set(["PRESERVE_ARCHIVE","PRESERVE_HISTORY","PRESERVE_SPORTING_RECORD","PRESERVE_VOTING_RECORD"]);
const code=(err:unknown)=>err instanceof Error&&/^D[1-4][A-Z]?_[A-Z_]+$/.test(err.message)?err.message:"D4_UNVERIFIED_INPUT";

export function planIndividualDeletionUnified(e:IndividualDeletionEvidence,mode:DeletionMode,registry:DeletionRegistryInventory,snapshot:OperationalSnapshot){
  const review:{path:string;reason:string}[]=[],warnings:{path:string;reason:string}[]=[],retained:{path:string;action:string}[]=[];
  const changes:RegistryChange[]=[];
  const reports:{path:string;temporaryId:string}[]=[];
  let digest:string|null=null;
  let classification:string|null=null;
  const result=(status:"PLAN_READY_LOCAL"|"REVIEW"|"BLOCKED")=>({
    status,classification,review,warnings,retained:status==="PLAN_READY_LOCAL"?retained:[],
    reports:status==="PLAN_READY_LOCAL"?reports:[],changes:status==="PLAN_READY_LOCAL"?changes:[],
    digest:status==="PLAN_READY_LOCAL"?digest:null,
    productionWriteAuthorized:false as const,deletionAuthorized:false as const,internalOnly:true as const,
    readerVerificationRequired:true as const,losslessArchiveRequired:true as const
  });
  let path="";
  try{
    // Refuse ambiguous native types. A future adapter must preserve Firestore
    // timestamps, references and other typed values losslessly before execution.
    const input=canonical({e,mode,registry,snapshot});
    const base=planIndividualDeletionRegistry(e,mode,registry);
    classification=base.decision.classification;
    for(const reason of base.issues)review.push({path:"",reason});
    for(const reason of base.warnings)warnings.push({path:"",reason});
    if(base.status!=="PARTIAL_PLAN")return result(base.status);
    check(snapshot.completeWithinKnownCollections===true&&snapshot.unresolved.length===0&&
      M04D4_REQUIRED_COLLECTIONS.every(k=>snapshot.coveredCollections.includes(k)),"D4_INVENTORY_COVERAGE");
    const operations=planIndividualDeletionOperations(e,mode,registry,snapshot);
    review.push(...operations.review);
    if(operations.status!=="PARTIAL_PLAN")return result(operations.status);
    const pid=e.playerId,cid=e.competitionId,full=base.decision.target==="competitionProfile";
    const source=registry.players.find(r=>r.id===pid)!.data;
    const name=base.decision.name;
    check(name===String(source.firstName)+" "+String(source.lastName)||name===String(source.lastName)+" "+String(source.firstName),"D4_NAME_MISMATCH");
    const sourceDocs=new Map<string,Data>();
    for(const [root,rows] of Object.entries(registry))for(const r of rows){
      const p=root==="teamEntries"||root==="withdrawalRegistrations"?r.id:root+"/"+r.id;
      check(!sourceDocs.has(p),"D4_DUPLICATE_DOCUMENT");sourceDocs.set(p,r.data);
    }
    const registryPaths=new Set(sourceDocs.keys());
    for(const r of snapshot.documents){check(!sourceDocs.has(r.path),"D4_DUPLICATE_DOCUMENT");sourceDocs.set(r.path,r.data);}
    const removed=new Set(base.changes.filter(c=>c.after===null&&/^(seasonPlayers|finalStagePlayers|seasonPlayerKeys|playerIdentityKeys)\//.test(c.path)).map(c=>c.path.split("/")[1]));
    const aliases=[pid,...removed];
    changes.push(...base.changes,...operations.changes);
    const matchIds=new Map<string,string>();
    const historicalResidualParents=new Set<string>();
    for(const entry of operations.entries){
      path=entry.path;
      if(preserved.has(entry.action)){retained.push({path,action:entry.action});continue;}
      if(entry.action!=="DEFER_REPORT_D1")continue;
      const [root,mid,group,version]=path.split("/");
      const phase=root==="matchReports"?"regularSeason":"finalStage";
      const r=sourceDocs.get(path),parent=sourceDocs.get(root+"/"+mid);
      const m=sourceDocs.get((phase==="regularSeason"?"matches":"finalStageMatches")+"/"+mid);
      check(r&&parent&&m&&["played","finished"].includes(String(m.status))&&parent.status==="published","D4_REPORT_PARENT");
      const sid=m.seasonId,home=m.homeTeamId,away=m.awayTeamId;
      check(id(sid)&&id(home)&&id(away)&&r.matchId===mid&&r.seasonId===sid&&parent.matchId===mid&&parent.seasonId===sid&&
        (m.competitionId===undefined||m.competitionId===cid)&&registry.seasons.some(s=>s.id===sid&&s.data.competitionId===cid),"D4_REPORT_SCOPE");
      check(!group||group==="versions"&&positive(r.version)&&String(r.version)===version&&positive(parent.version)&&r.version<=parent.version&&(r.status===undefined||r.status==="published"),"D4_VERSION");
      const payload=r.data;
      check(plain(payload)&&plain(payload.performances)&&plain(payload.performances[pid]),"D4_PERFORMANCE");
      const perf=payload.performances[pid];
      const roster=(phase==="regularSeason"?registry.seasonPlayers:registry.finalStagePlayers).filter(x=>x.data.playerId===pid&&x.data.seasonId===sid);
      check(roster.length===1,"D4_ROSTER_EVIDENCE");
      const reg=roster[0].data;
      let team=reg.teamId;
      if(phase==="regularSeason"&&Array.isArray(reg.transferHistory)&&reg.transferHistory.length){
        // D3B already reconciles every transfer with its durable document.
        check(date(m.date),"D4_MATCH_DATE");
        team=reg.initialTeamId;
        for(const t of reg.transferHistory){
          check(plain(t)&&date(t.effectiveDate)&&t.effectiveDate!==m.date,"D4_TRANSFER_DATE_AMBIGUOUS");
          if(t.effectiveDate<m.date)team=t.toTeamId;
        }
      }
      check(id(team)&&role(reg.role)&&perf.teamId===team&&(perf.role===undefined||perf.role===reg.role),"D4_TEAM_ROLE");
      // N25A: only a superseded, empty performance left after a correction.
      // Never synthesize attendance, clear a real event, or touch the current report.
      const parentPath=root+"/"+mid;
      const homeIds=payload.homePresentPlayerIds,awayIds=payload.awayPresentPlayerIds;
      if(group&&positive(r.version)&&positive(parent.version)&&r.version<parent.version&&
        Array.isArray(homeIds)&&Array.isArray(awayIds)&&!homeIds.includes(pid)&&!awayIds.includes(pid)){
        check(root==="matchReports"&&home!==away&&[home,away].includes(team)&&
          homeIds.every(id)&&awayIds.every(id)&&
          payload.matchId===mid&&["played","finished"].includes(String(payload.status))&&
          [payload.homeScore,payload.awayScore].every(v=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0)&&
          Array.isArray(payload.goals)&&payload.goals.every(plain),"D1_ATTENDANCE_AMBIGUOUS");
        check(perf.playerId===pid&&perf.status==="rated"&&(perf.vote===undefined||perf.vote===null)&&
          ["goals","assists","yellowCards","redCards"].every(k=>perf[k]===0)&&
          (perf.directRedCards===undefined||perf.directRedCards===0)&&
          (perf.goalsConceded===undefined||reg.role==="Portiere"&&perf.goalsConceded===0)&&
          Object.keys(perf).every(k=>["playerId","teamId","status","vote","role","goals","assists","yellowCards","redCards","directRedCards","goalsConceded"].includes(k)),
          "D1_ATTENDANCE_AMBIGUOUS");
        check(plain(parent.data)&&!aliases.some(a=>contains(parent,a)),"D1_ATTENDANCE_AMBIGUOUS");
        const job=sourceDocs.get("matchPublicationJobs/regular_"+mid);
        check(job&&job.status==="completed"&&job.matchId===mid&&job.seasonId===sid&&job.version===parent.version,"D4_PUBLICATION_JOB");
        const performances={...payload.performances};
        delete performances[pid];
        const after={...r,data:{...payload,performances}};
        check(!aliases.some(a=>contains(after,a)),"D1_UNKNOWN_REFERENCE");
        historicalResidualParents.add(parentPath);
        changes.push({path,before:r,after});
        warnings.push({path,reason:"N25A_RESIDUO_STORICO_VUOTO_ARCHIVIATO"});
        continue;
      }
      const projection=projectIndividualDeletedPlayer({player:{playerId:pid,competitionId:cid,name},
        match:{matchId:mid,seasonId:sid,competitionId:cid,homeTeamId:home,awayTeamId:away,phase},
        verifiedTeamId:team,verifiedRole:reg.role,report:group?{...r,status:"published"}:r});
      const after=projection.projected as Data;
      if(group&&r.status===undefined)delete after.status;
      const identity=matchIds.get(root+"/"+mid);
      check(!identity||identity===projection.temporaryId,"D4_VERSION_IDENTITY");
      matchIds.set(root+"/"+mid,projection.temporaryId);
      changes.push({path,before:r,after});
      reports.push({path,temporaryId:projection.temporaryId});
      for(const reason of projection.warnings)warnings.push({path,reason});
    }
    for(const parentPath of new Set([...matchIds.keys(),...historicalResidualParents])){
      path=parentPath;
      const parent=sourceDocs.get(path)!;
      const [root,mid]=path.split("/");
      const phase=root==="matchReports"?"regular":"final";
      if(parent.version!==undefined){
        check(positive(parent.version),"D4_VERSION");
        const latest=sourceDocs.get(path+"/versions/"+parent.version);
        check(latest&&latest.version===parent.version&&latest.matchId===mid&&latest.seasonId===parent.seasonId&&canonical(latest.data)===canonical(parent.data),"D4_LATEST_VERSION_MISMATCH");
      }
      const job=sourceDocs.get("matchPublicationJobs/"+phase+"_"+mid);
      check(!job||job.status==="completed"&&job.matchId===mid&&job.seasonId===parent.seasonId&&job.version===parent.version,"D4_PUBLICATION_JOB");
      const lock=sourceDocs.get("matchPublicationLocks/"+String(parent.seasonId));
      check(!lock||(typeof snapshot.observedAtMs==="number"&&typeof lock.expiresAtMs==="number"&&lock.expiresAtMs<=snapshot.observedAtMs),"D4_PUBLICATION_LOCK");
    }
    const byChange=new Map<string,RegistryChange>();
    for(const c of changes){
      path=c.path;
      check(!byChange.has(path)&&sourceDocs.has(path)&&canonical(c.before)===canonical(sourceDocs.get(path)),"D4_CHANGE_BASELINE");
      byChange.set(path,c);
    }
    const preservedPaths=new Set(retained.map(r=>r.path));
    for(const [p,original] of sourceDocs){
      path=p;
      const c=byChange.get(p),after=c?c.after:original;
      if(after===null)continue;
      if(preservedPaths.has(p)){check(!c,"D4_PRESERVE_MUTATION");continue;}
      const relevant=aliases.some(a=>p.includes(a)||contains(after,a));
      if(!relevant)continue;
      if(!full&&registryPaths.has(p)){
        const root=p.split("/")[0];
        const allowed=p==="players/"+pid||p==="playerPrivateProfiles/"+pid||
          (root==="playerIdentityKeys"&&after.playerId===pid&&after.competitionId===cid)||
          (["seasonPlayers","finalStagePlayers","historicalPlayerSeasonStats","seasonPlayerKeys"].includes(root)&&after.playerId===pid&&after.seasonId!==e.currentSeasonId&&
            registry.seasons.some(s=>s.id===after.seasonId&&s.data.competitionId===cid));
        if(allowed&&!Array.from(removed).some(a=>p.includes(a)||contains(after,a))){
          retained.push({path:p,action:"PRESERVE_HISTORICAL_REGISTRY"});continue;
        }
      }
      throw Error("D4_RESIDUAL_REFERENCE");
    }
    changes.sort((a,b)=>a.path.localeCompare(b.path));
    retained.sort((a,b)=>a.path.localeCompare(b.path));
    reports.sort((a,b)=>a.path.localeCompare(b.path));
    digest=createHash("sha256").update(canonical({schema:"M04D4",input,changes,retained,reports})).digest("hex");
    return JSON.parse(canonical(result("PLAN_READY_LOCAL"))) as ReturnType<typeof result>;
  }catch(err){
    review.push({path,reason:code(err)});return result("REVIEW");
  }
}
