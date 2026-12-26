import {createHash} from "node:crypto";
import {FieldValue,type Firestore} from "firebase-admin/firestore";
import {assertPlayerMergeUnlocked} from "../../services/player/playerMergeWriteGuard";
import {readOfficialPenaltySnapshot} from "./OfficialPenaltySnapshotServer";
import {projectOfficialPenaltySnapshot} from "../../services/standings/OfficialPenaltySnapshot";
import {planPenaltyChange} from "../../services/standings/StandingsPenaltyRegistry";
import {parsePenaltyAdminRequest,type PenaltyAdminState,type PenaltyAdminResult} from "../../services/standings/PenaltyAdminContract";

import {penaltyWriteMode} from "./PenaltyWriteActivation";

export function penaltyAdminWritesEnabled(){
 return penaltyWriteMode(process.env)!=="disabled";
}
function writableForDatabase(db:Firestore){
 const mode=penaltyWriteMode(process.env);
 if(mode==="disabled")return false;
 const project=(db as unknown as {projectId?:unknown}).projectId;
 const database=(db as unknown as {databaseId?:unknown}).databaseId;
 // The application deliberately uses the named database "default".
 return project===(mode==="demo"?"demo-ludi-penalties-m03d2":"ludi-os")&&database==="default";
}
function canonical(v:unknown):unknown{
 if(Array.isArray(v))return v.map(canonical);
 if(v!==null&&typeof v==="object")return Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b)).map(([k,x])=>[k,canonical(x)]));
 return v;
}
/** Hash ties confirmation to same admin, command, revision and complete sporting inputs.
 * It is a concurrency precondition, not an authorization credential. */
function fingerprint(v:unknown){return createHash("sha256").update(JSON.stringify(canonical(v))).digest("hex");}

export async function executePenaltyAdmin(db:Firestore,uid:string,raw:unknown):Promise<PenaltyAdminResult>{
 const request=parsePenaltyAdminRequest(raw);
 if(!/^[\w-]{1,128}$/.test(uid))throw Error("FORBIDDEN");
 const {seasonId,competitionId}=request;
 if(request.action==="commit"&&!writableForDatabase(db))throw Error("PENALTY_WRITES_DISABLED");
 return db.runTransaction(async tx=>{
  if((await tx.get(db.doc("admins/"+uid))).get("active")!==true)throw Error("FORBIDDEN");
  const snap=await readOfficialPenaltySnapshot(db,tx,seasonId);
  if(snap.season.competitionId!==competitionId)throw Error("SCOPE_MISMATCH");
  if(snap.season.status!=="active"||snap.season.isCurrent!==true||
    (snap.season.regularSeasonClosed!==undefined&&snap.season.regularSeasonClosed!==false))throw Error("SEASON_CLOSED");
  const current=projectOfficialPenaltySnapshot(snap);
  const refs=current.registeredTeamIds.map(id=>db.doc("teams/"+id));
  const names=refs.length?await tx.getAll(...refs):[];
  if(names.some(d=>!d.exists))throw Error("Squadra iscritta non presente nel catalogo.");
  const teams=names.map(d=>({teamId:d.id,name:String(d.get("aliasName")||d.get("name")||d.id),
    active:current.activeTeamIds.includes(d.id)})).sort((a,b)=>a.name.localeCompare(b.name,"it")||a.teamId.localeCompare(b.teamId));
  const writable=writableForDatabase(db);
  const state:PenaltyAdminState={seasonId,competitionId,registry:current.registry,teams,
   deductions:current.deductions,evaluations:current.evaluations,writable};
  if(request.action==="inspect")return {ok:true,state};
  await assertPlayerMergeUnlocked(db,tx);
  const [archive,publishing,jobs]=await Promise.all([tx.get(db.doc("historicalArchiveLocks/global")),tx.get(db.collection("matchPublicationLocks").limit(1)),tx.get(db.collection("matchPublicationJobs").where("status","in",["pending","running"]).limit(1))]);
  if(archive.exists||!publishing.empty||!jobs.empty)throw Error("SPORTING_BUSY");
  const plan=planPenaltyChange(current.registry,request.command,current.registeredTeamIds,current.activeTeamIds);
  const proposed=projectOfficialPenaltySnapshot(snap,plan.next.policy);
  const matchIds=new Set(snap.matches.map(m=>m.id));
  const relevantReports=snap.reports.filter(r=>r.data.seasonId===seasonId||matchIds.has(r.id)||matchIds.has(String(r.data.matchId))||matchIds.has(String((r.data.data as Record<string,unknown>|undefined)?.matchId)));
  const sorted=<T extends {id:string}>(rows:T[])=>rows.slice().sort((a,b)=>a.id.localeCompare(b.id));
  const token=fingerprint({uid,seasonId,competitionId,command:request.command,current:current.registry,
   format:snap.season.format,entries:sorted(snap.entries),matches:sorted(snap.matches),reports:sorted(relevantReports),
   registrations:sorted(snap.registrations),ledgers:sorted(snap.ledgers),awards:sorted(snap.awards),closures:sorted(snap.closures),
   deductions:proposed.deductions,evaluations:proposed.evaluations});
  if(request.action==="preview")return {ok:true,state,preview:{state,next:plan.next,deductions:proposed.deductions,
    evaluations:proposed.evaluations,changed:plan.changed,token}};
  if(token!==request.token)throw Error("PREVIEW_STALE");
  if(!plan.changed)return {ok:true,state};
  if(!writableForDatabase(db))throw Error("PENALTY_WRITES_DISABLED");
  const ref=db.doc("standingsPenaltyPolicies/"+seasonId);
  tx.create(ref.collection("revisions").doc(String(plan.next.revision)),{before:current.registry,after:plan.next,
    command:request.command,actorUid:uid,seasonId,competitionId,previewFingerprint:token,recordedAt:FieldValue.serverTimestamp()});
  tx.set(ref,plan.next);
  return {ok:true,state:{...state,registry:plan.next,deductions:proposed.deductions,evaluations:proposed.evaluations}};
 });
}
