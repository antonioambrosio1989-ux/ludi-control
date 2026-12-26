/** M03C: isolated persistence rehearsal only. No production API or activation. */
import type { App } from "firebase-admin/app";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { assertPlayerMergeUnlocked } from "../../services/player/playerMergeWriteGuard";
import { verifyWithdrawalPublishedSnapshot } from "../../services/withdrawal/WithdrawalPublishedBoundaryRules";
import { emptyPenaltyRegistry, readPenaltyRegistry, planPenaltyChange, parsePenaltyCommand } from "../../services/standings/StandingsPenaltyRegistry";

const project="demo-ludi-penalties-m03c";
function guard(app: App) {
  if (process.env.NODE_ENV !== "test" || process.env.LUDI_M03C_ISOLATED !== "1" ||
      process.env.GCLOUD_PROJECT !== project || process.env.GOOGLE_CLOUD_PROJECT !== project ||
      app.options.projectId !== project || process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:18680" ||
      process.env.VERCEL || process.env.CLOUD_RUN_JOB)
    throw Error("M03C: solo emulatore demo isolato.");
  return getFirestore(app,"default");
}
const validId=(id:string)=>typeof id==="string" && /^[A-Za-z0-9_-]{1,128}$/.test(id);

/** uid is supplied by a trusted server caller only, not a request payload.
 * A production integration must also verify a non-revoked bearer token and fresh sporting projection. */
export async function executePenaltyRegistryDemo(app: App, uid:string, seasonId:string, input:unknown) {
  const db=guard(app);
  if (!validId(uid)||!validId(seasonId)) throw Error("Identificativo non valido.");
  const command=parsePenaltyCommand(input);
  const seasonRef=db.doc("seasons/"+seasonId);
  const ref=db.doc("standingsPenaltyPolicies/"+seasonId);
  return db.runTransaction(async tx=>{
    await assertPlayerMergeUnlocked(db,tx);
    const [admin,season,archive,publishing,entries,withdrawals,before]=await Promise.all([
      tx.get(db.doc("admins/"+uid)),tx.get(seasonRef),tx.get(db.doc("historicalArchiveLocks/global")),
      tx.get(db.collection("matchPublicationLocks").limit(1)),
      tx.get(seasonRef.collection("teamEntries")),tx.get(seasonRef.collection("withdrawalRegistrations")),tx.get(ref),
    ]);
    if (admin.get("active")!==true) throw Error("FORBIDDEN");
    if (archive.exists||!publishing.empty) throw Error("Operazione sportiva in corso.");
    const s=season.data();
    if (!s || s.status!=="active" || s.isCurrent!==true || (s.regularSeasonClosed!==undefined && s.regularSeasonClosed!==false) ||
        typeof s.competitionId!=="string" || !validId(s.competitionId) ||
        !["single_round_robin","double_round_robin"].includes(s.format))
      throw Error("Stagione non modificabile.");
    const registered=entries.docs.map(d=>d.id);
    const retired=verifyWithdrawalPublishedSnapshot(seasonId,withdrawals.docs.map(d=>({...d.data(),id:d.id})));
    if (retired.some(r=>!registered.includes(r.teamId))) throw Error("Registro ritiri incoerente.");
    const inactive=new Set(retired.filter(r=>r.state==="active").map(r=>r.teamId));
    for (const d of entries.docs) {
      const row=d.data();
      if (!validId(d.id)||d.id==="__ludi_bye__"||(row.teamId!==undefined&&row.teamId!==d.id)||
        (row.seasonId!==undefined&&row.seasonId!==seasonId)||!["active","withdrawn","completed"].includes(row.status)||
        (row.status==="withdrawn"&&!inactive.has(d.id))) throw Error("Iscrizione incoerente.");
    }
    const active=entries.docs.filter(d=>d.get("status")==="active"&&!inactive.has(d.id)).map(d=>d.id);
    const current=before.exists ? readPenaltyRegistry(before.data(),registered) : emptyPenaltyRegistry();
    const planned=planPenaltyChange(current,command,registered,active);
    if (!planned.changed) return planned;
    const history=ref.collection("revisions").doc(String(planned.next.revision));
    tx.create(history,{before:current,after:planned.next,command,actorUid:uid,seasonId,competitionId:s.competitionId,
      recordedAt:FieldValue.serverTimestamp()});
    tx.set(ref,planned.next);
    return planned;
  });
}
