import { FieldValue, type Firestore, type DocumentData } from "firebase-admin/firestore";
import { requirePlayerMergeLock } from "./playerMergeLock";
import { canApplyMergeInDemo, mergePlanDigest } from "./playerMergeSafety";

const roots = new Set(["players", "playerPrivateProfiles", "seasonPlayers", "seasonPlayerKeys",
  "playerMergeTombstones", "seasonTransfers", "historicalPlayerSeasonStats", "matchReports", "hallOfFame", "hallOfChampions", "disciplinaryRecords"]);
function required(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}
function validPath(path: unknown): path is string {
  if (typeof path !== "string") return false;
  const parts = path.split("/");
  if (parts.some(p => !p || p === "." || p === "..")) return false;
  return (parts.length === 2 && roots.has(parts[0])) ||
    (parts.length >= 4 && parts.length % 2 === 0 && parts[parts.length-2] === "settings" && parts[0] !== "playerMergeAudits");
}
function map(value: unknown): value is DocumentData {
  return !!value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}

// Demo only. A successful restoration of the known write set is not proof
// that no other writer has introduced references elsewhere (V3-D).
export async function restorePlayerMerge(db: Firestore, uid: string, input: Record<string, unknown>, lockToken?: string) {
  const projectId = (db as unknown as {projectId?: unknown}).projectId;
  required(typeof projectId === "string" && canApplyMergeInDemo(process.env, projectId), "Ripristino solo demo.");
  required(input.action === "restore-preview" || input.action === "restore-apply", "Azione non valida.");
  required(typeof input.auditId === "string" && /^[A-Za-z0-9_-]{1,180}$/.test(input.auditId), "ID audit non valido.");
  const apply = input.action === "restore-apply";
  if (apply) required(typeof input.restoreDigest === "string" && /^[a-f0-9]{64}$/.test(input.restoreDigest), "Anteprima ripristino obbligatoria.");
  const auditRef = db.collection("playerMergeAudits").doc(input.auditId);
  return db.runTransaction(async tx => {
    if (apply) await requirePlayerMergeLock(db, tx, lockToken, "restore-apply");
    const audit = await tx.get(auditRef);
    const data = audit.data();
    required(audit.exists && data && data.version === "v3-d2c2" && data.status === "completed", "Audit non ripristinabile o gia ripristinato.");
    required(typeof data.targetPlayerId === "string" && typeof data.sourcePlayerId === "string" && data.targetPlayerId !== data.sourcePlayerId, "Identita audit non valida.");
    const paths: unknown = data.affectedPaths;
    required(Array.isArray(paths) && paths.length > 0 && paths.length <= 180 && paths.length === data.documentsAffected && paths.every(validPath) && new Set(paths).size === paths.length, "Percorsi audit non validi.");
    required(paths.includes(`players/${data.targetPlayerId}`) && paths.includes(`players/${data.sourcePlayerId}`), "Profili assenti dal backup.");
    const backups = await tx.get(auditRef.collection("playerMergeBackupDocuments"));
    required(backups.size === paths.length, "Backup incompleto.");
    const entries = backups.docs.map(doc => {
      const b = doc.data();
      required(validPath(b.path) && paths.includes(b.path), "Percorso backup non valido.");
      required((b.operation === "create" && b.existed === false && b.before === null) ||
        ((b.operation === "delete" || b.operation === "set") && b.existed === true && map(b.before)), "Backup non valido.");
      // All backup documents were created in the same commit as the audit.
      required(doc.updateTime?.isEqual(audit.updateTime!) && doc.createTime?.isEqual(audit.createTime!), "Backup modificato dopo l'unione.");
      return {path: b.path as string, operation: b.operation as string, before: b.before as DocumentData | null};
    });
    required(new Set(entries.map(e=>e.path)).size === paths.length, "Backup duplicato.");
    required(entries.some(e=>e.path===`players/${data.sourcePlayerId}` && e.operation==="delete") && entries.some(e=>e.path===`players/${data.targetPlayerId}` && e.operation==="set"), "Backup profili non valido.");
    const tombstonePath = `playerMergeTombstones/${data.sourcePlayerId}`;
    const markers = entries.filter(e=>e.path.startsWith("playerMergeTombstones/"));
    required(markers.length===1 && markers[0].path===tombstonePath && markers[0].operation==="create", "Registro unione assente o non valido.");
    const refs = entries.map(e=>db.doc(e.path));
    const current = await Promise.all(refs.map(ref=>tx.get(ref)));
    entries.forEach((e,i)=>{
      const now = current[i];
      if (e.operation === "delete") required(!now.exists, "Documento ricreato dopo l'unione: "+e.path);
      else required(now.exists && now.updateTime?.isEqual(audit.createTime!), "Documento modificato dopo l'unione: "+e.path);
    });
    const marker = current[entries.findIndex(e=>e.path===tombstonePath)];
    required(marker.get("targetPlayerId")===data.targetPlayerId && marker.get("version")==="v3-d2c2", "Registro unione incoerente.");
    const restoreDigest = mergePlanDigest(uid,data.targetPlayerId,data.sourcePlayerId,[
      {path:auditRef.path,operation:"restore-audit",before:{data,createdAt:audit.createTime}},
      ...entries.map((e,i)=>({path:e.path,operation:"restore-"+e.operation,before:{backup:e.before,current:current[i].data()??null,updateTime:current[i].updateTime??null}})),
    ]);
    const result = {auditId:auditRef.id,documentsAffected:entries.length,restoreDigest,targetPlayerId:data.targetPlayerId,sourcePlayerId:data.sourcePlayerId};
    if (!apply) return {...result,preview:true};
    required(input.restoreDigest === restoreDigest, "Anteprima ripristino non valida o obsoleta.");
    // All reads above; all writes below. No partial restoration.
    entries.forEach((e,i)=>{
      if (e.operation === "create") tx.delete(refs[i]);
      else if (e.operation === "delete") tx.create(refs[i],e.before!);
      else tx.set(refs[i],e.before!);
    });
    tx.update(auditRef,{status:"restored",restoredAt:FieldValue.serverTimestamp(),restoredBy:uid,restoreDigest});
    return {...result,restored:true};
  },{maxAttempts:3});
}
