import { createHash } from "node:crypto";
import { FieldValue, Timestamp, type DocumentSnapshot, type Firestore, type QuerySnapshot } from "firebase-admin/firestore";
import { canApplyMergeInDemo } from "./playerMergeSafety";
import { PLAYER_MERGE_LOCK_PATH } from "./playerMergeLock";

const MIN_RECOVERY_AGE_MS = 15 * 60_000;
const HISTORY_LIMIT = 50;
const LOCK_LIMIT = 25;
const text = (value: unknown) => typeof value === "string" ? value.slice(0, 250) : "";
const iso = (value: unknown) => value instanceof Timestamp ? value.toDate().toISOString() : null;
function demo(db: Firestore) {
  const id = (db as unknown as {projectId?: unknown}).projectId;
  return typeof id === "string" && canApplyMergeInDemo(process.env, id);
}
function fingerprint(snap: DocumentSnapshot, uid: string) {
  const token = snap.get("token");
  if (!snap.exists || typeof token !== "string" || !token || !snap.updateTime) return null;
  return createHash("sha256").update(JSON.stringify([uid, token, snap.updateTime.seconds, snap.updateTime.nanoseconds])).digest("hex");
}
function recoverable(snap: DocumentSnapshot) {
  const time = snap.get("acquiredAt");
  return snap.exists && (snap.get("action") === "apply" || snap.get("action") === "restore-apply") &&
    time instanceof Timestamp && Date.now() - time.toMillis() >= MIN_RECOVERY_AGE_MS;
}
export async function inspectPlayerMergeOperations(db: Firestore, uid: string) {
  const [history, merge, archive, automation, quiz, publications, unfinished, live] = await Promise.all([
    db.collection("playerMergeAudits").orderBy("at", "desc").limit(HISTORY_LIMIT + 1).get(),
    db.doc(PLAYER_MERGE_LOCK_PATH).get(),
    db.doc("historicalArchiveLocks/global").get(),
    db.collection("playerMergeAutomationLocks").limit(LOCK_LIMIT + 1).get(),
    db.collection("gamesQuizGenerationLocks").limit(LOCK_LIMIT + 1).get(),
    db.collection("matchPublicationLocks").limit(LOCK_LIMIT + 1).get(),
    db.collection("matchPublicationJobs").where("status", "in", ["pending", "running", "failed"]).limit(LOCK_LIMIT + 1).get(),
    db.collection("liveCenterState").where("active", "==", true).limit(LOCK_LIMIT + 1).get(),
  ]);
  const demoAllowed = demo(db);
  const recoveryDigest = demoAllowed && recoverable(merge) ? fingerprint(merge, uid) : null;
  // Never send lock tokens, private profile data or raw backup documents to clients.
  const locks = [
    { label: "Player Merge", active: merge.exists, detail: text(merge.get("action")), since: iso(merge.get("acquiredAt")) },
    { label: "Archivio storico", active: archive.exists, detail: text(archive.get("action")), since: iso(archive.get("acquiredAt")) },
    ...([ ["Automatismi WhatsApp / immagini / votazioni", automation], ["Weekly Quiz", quiz], ["Blocchi tabellini", publications], ["Elaborazioni tabellini", unfinished], ["Partite LIVE (registro)", live] ] as [string, QuerySnapshot][]).map(([label, q]) => {
      return { label, active: !q.empty, detail: `${Math.min(q.size, LOCK_LIMIT)}${q.size > LOCK_LIMIT ? "+" : ""}`, since: null };
    }),
  ];
  return { demoAllowed, recoveryDigest, locks, historyTruncated: history.size > HISTORY_LIMIT,
    history: history.docs.slice(0, HISTORY_LIMIT).map(doc => {
      const d = doc.data();
      return { auditId: doc.id, sourcePlayerId: text(d.sourcePlayerId), targetPlayerId: text(d.targetPlayerId),
        sourcePlayerName: text(d.sourcePlayerName), targetPlayerName: text(d.targetPlayerName),
        status: text(d.status), version: text(d.version), at: iso(d.at), restoredAt: iso(d.restoredAt),
        documentsAffected: typeof d.documentsAffected === "number" ? d.documentsAffected : 0,
        eligible: demoAllowed && d.version === "v3-d2c2" && d.status === "completed" };
    }) };
}

// Only the global merge mutex is fenced at EVERY data commit. Revoking its
// exact token transactionally prevents a paused merge from subsequently writing.
// Never revoke archive/automation/publication locks here: their work is multistep.
export async function recoverPlayerMergeLock(db: Firestore, uid: string, input: Record<string, unknown>) {
  if (!demo(db)) throw new Error("Recupero blocco solo demo.");
  if (input.confirmation !== "OPERAZIONE TERMINATA" || typeof input.recoveryDigest !== "string" || !/^[a-f0-9]{64}$/.test(input.recoveryDigest))
    throw new Error("Conferma esplicita e verifica del blocco obbligatorie.");
  const ref = db.doc(PLAYER_MERGE_LOCK_PATH);
  const audit = db.collection("playerMergeRecoveryAudits").doc();
  return db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!recoverable(snap) || fingerprint(snap, uid) !== input.recoveryDigest)
      throw new Error("Blocco cambiato, assente o troppo recente. Aggiornare lo stato.");
    tx.create(audit, { uid, action: text(snap.get("action")), acquiredAt: snap.get("acquiredAt"), recoveredAt: FieldValue.serverTimestamp(), reason: "operator-confirmed-stopped" });
    tx.delete(ref);
    return { recovered: true, recoveryAuditId: audit.id };
  });
}
