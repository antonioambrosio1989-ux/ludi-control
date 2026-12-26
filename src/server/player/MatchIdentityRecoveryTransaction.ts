import { FieldValue, type Firestore, type DocumentData, type Timestamp, type DocumentReference } from "firebase-admin/firestore";
import { recoveryFingerprint, planMatchIdentityRecovery, type IdentityRecoveryItem } from "../../services/match/MatchIdentityRecovery";
import { assertExclusivePlayerWriteAvailable } from "./PlayerWriteCoordination";

const need = (v: unknown, code: string): void => { if (!v) throw Error(code); };
function sameTime(t: Timestamp,s:string) {
  const match=/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(s);
  return !!match && new Date(t.seconds*1000).toISOString().slice(0,19)===match[1] && String(t.nanoseconds).padStart(9,"0")===(match[2]??"").padEnd(9,"0");
}
function contains(v:unknown,needle:string):boolean {
  if(typeof v==="string")return v.includes(needle);
  if(Array.isArray(v))return v.some(x=>contains(x,needle));
  return !!v&&typeof v==="object"&&Object.entries(v).some(([k,x])=>k.includes(needle)||contains(x,needle));
}
const name=(s:unknown)=>typeof s==="string"?s.normalize("NFD").replace(/\p{M}/gu,"").trim().replace(/\s+/g," ").toLocaleLowerCase("it"):"";
export type ApprovedRecoveryItem = IdentityRecoveryItem & {firstName:string;lastName:string;versions:{id:string;updateTime:string}[];versionCount:number;inactiveRosterIds:string[]};
export const M06_RUN_PATH="matchIdentityRecoveryRuns/m06-2026-27-v1";
/** This function is not itself an authorization boundary. The sole production caller
 * is the fixed-plan admin endpoint. No notifications, publication jobs or statistics
 * jobs are started. All existing version documents remain intact. */
export async function executeMatchIdentityRecovery(db:Firestore, items:readonly ApprovedRecoveryItem[], actor:string, mode:"preview"|"commit", digest:string) {
  need(items.length===9&&new Set(items.map(x=>x.path)).size===9&&new Set(items.map(x=>x.newId)).size===9&&new Set(items.map(x=>x.oldId)).size===5,"PLAN_SCOPE");
  need(/^[a-f0-9]{64}$/.test(digest)&&digest===recoveryFingerprint(items)&&!!actor,"PLAN_SCOPE");
  const runRef=db.doc(M06_RUN_PATH);
  return db.runTransaction(async tx=>{
    const admin=await tx.get(db.doc("admins/"+actor));
    need(admin.get("active")===true,"ADMIN_REVOKED");
    const run=await tx.get(runRef);
    if(run.exists){
      need(run.get("digest")===digest&&run.get("count")===9&&run.get("status")==="committed","RUN_CONFLICT");
      return {status:"ALREADY_COMMITTED" as const,count:9,digest};
    }
    await assertExclusivePlayerWriteAvailable(db,tx);
    const targetIds=[...new Set(items.map(x=>x.oldId))];
    const maxRows=10000;
    const read=async (root:string)=>{
      const s=await tx.get(db.collection(root).limit(maxRows+1));
      need(s.size<=maxRows,"SCAN_LIMIT");
      return s.docs;
    };
    // These are the ancillary sources explicitly checked in the M06 audit.
    // Read within the same transaction so an intervening change aborts/retries.
    const allReports=await read("matchReports");
    const finalReports=await read("finalStageMatchReports");
    const awards=await read("matchweekAwards");
    const lineups=await read("matchLineups");
    const requests=await read("lineupRequests");
    const drafts=await read("matchReportDrafts");
    const profiles=await read("players");
    const markers=await read("playerMergeTombstones");
    const memberships=await read("seasonPlayers");
    const finalMemberships=await read("finalStagePlayers");
    for(const item of items)need(![...allReports,...finalReports,...awards,...lineups,...requests,...drafts].some(r=>contains(r.data(),item.newId)),"NEW_ID_ALREADY_PRESENT");
    for(const old of targetIds){
      const scope=items.filter(i=>i.oldId===old),first=scope[0];
      const expected=scope.map(i=>i.path).sort();
      const actual=allReports.filter(r=>contains(r.data(),old)).map(r=>r.ref.path).sort();
      need(JSON.stringify(expected)===JSON.stringify(actual),"REPORT_SCOPE_CHANGED");
      need(![...finalReports,...awards,...lineups,...requests,...drafts,...finalMemberships].some(r=>contains(r.data(),old)||r.id.includes(old)),"ANCILLARY_REFERENCE_CHANGED");
      need(!profiles.some(r=>r.id===old||r.get("competitionId")===first.seasonId.replace("_2026-27","")&&((name(r.get("firstName"))===name(first.firstName)&&name(r.get("lastName"))===name(first.lastName))||(name(r.get("firstName"))===name(first.lastName)&&name(r.get("lastName"))===name(first.firstName)))),"PROFILE_CHANGED");
      need(!markers.some(r=>r.id===old||r.get("targetPlayerId")===old),"MARKER_CHANGED");
      const roster=memberships.filter(r=>r.get("playerId")===old);
      need(roster.every(r=>r.get("status")==="inactive"&&r.get("seasonId")===first.seasonId)&&JSON.stringify(roster.map(r=>r.id).sort())===JSON.stringify([...first.inactiveRosterIds].sort()),"ROSTER_CHANGED");
    }
    const writes: {ref:DocumentReference;previous:DocumentReference;next:DocumentReference;job:DocumentReference;hasPrevious:boolean;hasJob:boolean;current:DocumentData;plan:ReturnType<typeof planMatchIdentityRecovery>;item:ApprovedRecoveryItem}[]=[];
    for(const item of items){
      const ref=db.doc(item.path),mid=ref.id,job=db.doc("matchPublicationJobs/regular_"+mid);
      const previous=ref.collection("versions").doc(String(item.version)),next=ref.collection("versions").doc(String(item.version+1));
      const [r,m,s,j,history]=await Promise.all([
        tx.get(ref),tx.get(db.doc("matches/"+mid)),tx.get(db.doc("seasons/"+item.seasonId)),tx.get(job),tx.get(ref.collection("versions").limit(201))
      ]);
      need(r.exists&&!!r.updateTime&&sameTime(r.updateTime,item.updateTime)&&s.get("status")==="active","STALE_REPORT");
      need(history.size===item.versionCount&&history.size<=200&&!history.docs.some(d=>d.id===next.id),"VERSION_HISTORY_CHANGED");
      for(const expected of item.versions){
        const version=history.docs.find(d=>d.id===expected.id);
        need(!!version?.updateTime&&sameTime(version.updateTime,expected.updateTime),"VERSION_HISTORY_CHANGED");
      }
      const current=r.data()!;
      const prev=history.docs.find(d=>d.id===previous.id);
      if(prev)need(recoveryFingerprint(prev.get("data"))===recoveryFingerprint(current.data),"VERSION_BASELINE_CHANGED");
      if(j.exists)need(j.get("status")==="completed"&&j.get("version")===item.version&&j.get("phase")==="regular"&&j.get("seasonId")===item.seasonId&&j.get("matchId")===mid,"PUBLICATION_JOB_CHANGED");
      const plan=planMatchIdentityRecovery(current,m.data(),item.updateTime,item);
      writes.push({ref,previous,next,job,hasPrevious:!!prev,hasJob:j.exists,current,plan,item});
    }
    if(mode==="preview")return {status:"READY" as const,count:9,digest};
    const stamp=FieldValue.serverTimestamp();
    for(const {ref,previous,next,job,hasPrevious,hasJob,current,plan,item} of writes){
      const common={matchId:ref.id,seasonId:item.seasonId,publishedAt:current.publishedAt??null};
      if(!hasPrevious)tx.create(previous,{...common,version:item.version,data:current.data,revisionKind:"identity-baseline"});
      tx.create(next,{...common,version:plan.version,data:plan.data,identityRecovery:plan.identityRecovery,revisionKind:"identity-recovery",revisedBy:actor,revisedAt:stamp});
      tx.update(ref,{...plan,updatedAt:stamp});
      if(hasJob)tx.update(job,{version:plan.version,updatedAt:stamp});
    }
    tx.create(runRef,{digest,count:9,status:"committed",actor,committedAt:stamp});
    return {status:"COMMITTED" as const,count:9,digest};
  }, {maxAttempts:1});
}
