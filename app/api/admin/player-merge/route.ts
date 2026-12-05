import "server-only";
import { NextRequest } from "next/server";
import { productionMergePreviewAllowed } from "@/src/services/player/playerMergeProductionPreview";
import { canApplyMergeInDemo, mergePlanDigest } from "@/src/services/player/playerMergeSafety";
import { acquirePlayerMergeLock, requirePlayerMergeLock, releasePlayerMergeLock } from "@/src/services/player/playerMergeLock";
import { inspectPlayerMergeOperations, recoverPlayerMergeLock } from "@/src/services/player/PlayerMergeOperations";
import { discoverPlayerMergeCollections, MergeScanBudget, MergeReadMetrics, isMergeQuotaError, mergeRootAndGroupReader, isRestoredMergeBackup } from "@/src/services/player/playerMergeCollectionInventory";
import { readShadowRevision, prepareShadowIndex, stageShadowIndex, SHADOW_REVISION_PATH } from "@/src/services/player/playerMergeShadowIndex";
import { restorePlayerMerge } from "@/src/services/player/playerMergeRestore";
import { validateMergeTransfers } from "@/src/services/player/playerMergeTransfers";
import { isDeepStrictEqual } from "node:util";
import { FieldValue, DocumentReference, type DocumentData, type QueryDocumentSnapshot } from "firebase-admin/firestore";
import { adminDb } from "@/src/lib/firebaseAdmin";
import { requireAdminApi } from "@/src/lib/requireAdminApi";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;
const idPattern = /^[A-Za-z0-9_-]{1,180}$/;
const allowedCollections = new Set([
  "historicalPlayerSeasonStats", "seasonPlayers", "seasonPlayerKeys",
  "matchReports", "hallOfFame", "hallOfChampions",
  "disciplinaryRecords", "players", "playerPrivateProfiles",
]);
function required(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}
const respond = (data: object, code = 200) => Response.json(data, {
  status: code, headers: { "Cache-Control": "no-store" },
});
const idOf = (seasonId: string, playerId: string) =>
  "sp_" + Buffer.from(JSON.stringify([seasonId, playerId]), "utf8").toString("base64url");


// Preserva Timestamp, GeoPoint e altri valori Firestore; non sostituisce sottostringhe.
function rewrite(value: unknown, source: string, target: string): unknown {
  if (value === source) return target;
  if (Array.isArray(value)) return value.map(x => rewrite(x, source, target));
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return value;
  const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const [key, child] of Object.entries(value)) {
    const newKey = key === source ? target : key;
    if (Object.prototype.hasOwnProperty.call(out, newKey))
      throw new Error("Conflitto nelle prestazioni indicizzate per giocatore. Unione annullata.");
    out[newKey] = rewrite(child, source, target);
  }
  return Object.fromEntries(Object.entries(out));
}
function mentions(value: unknown, id: string): boolean {
  if (value === id) return true;
  if (value instanceof DocumentReference) return value.path.split("/").includes(id);
  if (Array.isArray(value)) return value.some(x => mentions(x, id));
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return false;
  return Object.entries(value).some(([k, x]) => k === id || mentions(x, id));
}

type Planned = {ref: DocumentReference<DocumentData>; before: DocumentData; after?: DocumentData; remove?: boolean};
function normalizeSeasonMetadata(target: unknown, source: unknown) {
  const list = [...(Array.isArray(target) ? target : [])];
  const known = new Set(list.map((x: {seasonId?: string}) => x?.seasonId).filter(Boolean));
  for (const x of Array.isArray(source) ? source : []) {
    if (!x?.seasonId || known.has(x.seasonId)) continue;
    list.push(x); known.add(x.seasonId);
  }
  return list;
}
function combineProfile(target: DocumentData, source: DocumentData): DocumentData {
  const patch: DocumentData = { ...target };
  for (const field of ["photoUrl", "coverImageUrl", "preferredFoot", "baseRating"])
    if ((patch[field] === undefined || patch[field] === null || patch[field] === "") && source[field] !== undefined && source[field] !== null)
      patch[field] = source[field];
  if ((!patch.nationality || patch.nationality === "IT") && source.nationality && source.nationality !== "IT") patch.nationality = source.nationality;
  patch.historicalImportSources = normalizeSeasonMetadata(target.historicalImportSources, source.historicalImportSources);
  const achievements = new Map<string, unknown>();
  for (const x of [...(Array.isArray(target.achievements) ? target.achievements : []), ...(Array.isArray(source.achievements) ? source.achievements : [])]) {
    if (x?.id && !achievements.has(x.id)) achievements.set(x.id, x);
  }
  if (achievements.size) patch.achievements = [...achievements.values()];
  patch.updatedAt = FieldValue.serverTimestamp();
  return patch;
}

export async function POST(request: NextRequest) {
  let metrics = new MergeReadMetrics();
  let action = "auth";
  let uid: string;
  let lockToken: string | undefined;
  try { ({ uid } = await requireAdminApi(request)); }
  catch (error) {
    console.error("R3D ADMIN AUTH:", error instanceof Error ? error.message : "UNKNOWN");
    if (isMergeQuotaError(error)) return respond({error: "Quota Firestore esaurita. Riprovare dopo il rinnovo della quota."}, 503);
    return respond({error: "Autenticazione amministratore richiesta."}, 403);
  }
  try {
    if (Number(request.headers.get("content-length") || 0) > 4096) return respond({error:"Richiesta troppo grande."},413);
    const raw: unknown = await request.json();
    required(raw && typeof raw === "object" && !Array.isArray(raw), "Richiesta non valida.");
    const input = raw as Record<string, unknown>;
    if (typeof input.action === "string" && ["inventory-readiness", "history", "recover-merge-lock", "preview", "apply", "restore-preview", "restore-apply"].includes(input.action)) action = input.action;
    // V3-A: nessuna esecuzione reale prima della certificazione della concorrenza.
    const runtimeProjectId = (adminDb as unknown as { projectId?: unknown }).projectId;
    const applyAllowed = process.env.NODE_ENV === "test" &&
      typeof runtimeProjectId === "string" &&
      canApplyMergeInDemo(process.env, runtimeProjectId);
    const productionPreview = productionMergePreviewAllowed(process.env, adminDb);
    if (input.action === "inventory-readiness") {
      if (!productionPreview) return respond({error:"Anteprima esaustiva produzione non autorizzata."},403);
      await requireAdminApi(request, true);
      metrics = new MergeReadMetrics("inventory-readiness");
      // Diagnostic only: this intentionally acquires no leases and writes nothing.
      // Discovery and pagination are not a consistent database snapshot.
      const inventory = await discoverPlayerMergeCollections(adminDb, metrics);
      const budget = new MergeScanBudget(metrics);
      const groups = [...new Set(["versions", "questions", "settings", ...inventory.nestedGroups])];
      const reader = mergeRootAndGroupReader(adminDb, budget, groups);
      let rootDocuments = 0;
      let nestedDocuments = 0;
      for (const root of inventory.roots) rootDocuments += (await reader.root(root)).docs.length;
      for (const group of groups) nestedDocuments += (await reader.group(group)).docs.filter(doc => doc.ref.path.split("/").length > 2).length;
      const operations = await inspectPlayerMergeOperations(adminDb, uid);
      metrics.checkDeadline();
      return respond({readOnly:true, complete:true, consistentSnapshot:false, applyAllowed:false,
        rootCollections:inventory.roots.length, nestedGroups:inventory.nestedGroups.length,
        rootDocuments, nestedDocuments, locks:operations.locks, metrics:metrics.summary()});
    }
    if (input.action === "preview" && process.env.LUDI_PLAYER_MERGE_PRODUCTION_PREVIEW === "true") {
      if (!productionPreview && !applyAllowed) return respond({error:"Ambiente anteprima esaustiva non autorizzato."},403);
      if (productionPreview) await requireAdminApi(request, true);
    }
    if (input.action === "history") return respond(await inspectPlayerMergeOperations(adminDb, uid));
    if (input.action === "recover-merge-lock") {
      if (!applyAllowed) return respond({error:"Recupero blocco consentito solo nel progetto demo."},403);
      return respond(await recoverPlayerMergeLock(adminDb, uid, input));
    }
    if (input.action === "restore-preview" || input.action === "restore-apply") {
      if (!applyAllowed) return respond({error:"Ripristino consentito solo nel progetto demo."},403);
      if (input.action === "restore-apply") lockToken = await acquirePlayerMergeLock(adminDb, "restore-apply");
      return respond(await restorePlayerMerge(adminDb, uid, input, lockToken, metrics));
    }
    required(input.action === "preview" || input.action === "apply", "Azione non valida.");
    required(typeof input.targetPlayerId === "string" && idPattern.test(input.targetPlayerId), "ID principale non valido.");
    required(typeof input.sourcePlayerId === "string" && idPattern.test(input.sourcePlayerId), "ID duplicato non valido.");
    const targetId = input.targetPlayerId as string, sourceId = input.sourcePlayerId as string;
    required(targetId !== sourceId, "Selezionare due profili differenti.");
    if (input.action === "apply" && !applyAllowed)
      return respond({error:"V3-B: unione sospesa in produzione; disponibile solo l'analisi."},403);
    if (input.action === "apply")
      required(typeof input.planDigest === "string" && /^[a-f0-9]{64}$/.test(input.planDigest),
        "Anteprima obbligatoria. Ripetere l'analisi.");
    if (input.action === "apply") lockToken = await acquirePlayerMergeLock(adminDb, "apply");
    const targetRef=adminDb.doc(`players/${targetId}`), sourceRef=adminDb.doc(`players/${sourceId}`);
    const targetPrivateRef=adminDb.doc(`playerPrivateProfiles/${targetId}`),sourcePrivateRef=adminDb.doc(`playerPrivateProfiles/${sourceId}`);
    const [targetSnap,sourceSnap,targetPrivateSnap,sourcePrivateSnap]=await Promise.all([
      targetRef.get(),sourceRef.get(),targetPrivateRef.get(),sourcePrivateRef.get(),
    ]);
    required(targetSnap.exists && sourceSnap.exists, "Uno dei profili non esiste più. Aggiornare l'elenco.");
    const target=targetSnap.data()!,source=sourceSnap.data()!;
    const sourceTombstone=adminDb.doc(`playerMergeTombstones/${sourceId}`);
    const targetTombstone=adminDb.doc(`playerMergeTombstones/${targetId}`);
    const tombstones=await Promise.all([sourceTombstone.get(),targetTombstone.get()]);
    required(tombstones.every(x=>!x.exists), "Profilo gia unificato: operazione bloccata.");
    required(typeof target.competitionId === "string" && !!target.competitionId && target.competitionId === source.competitionId, "Competizioni differenti: unione vietata.");
    required(target.birthYear == null && source.birthYear == null,
      "Anno di nascita presente in un profilo pubblico: correggere prima i dati privati.");
    const yearA=targetPrivateSnap.get("birthYear");
    const yearB=sourcePrivateSnap.get("birthYear");
    if (yearA != null && yearB != null && Number(yearA)!==Number(yearB))
      throw new Error("Anni di nascita differenti: correggere l'identità prima dell'unione.");

    // Audit completo delle raccolte radice. Variazioni ignote = BLOCCO, mai eliminazione cieca.
    const inventory = (applyAllowed || (input.action === "preview" && productionPreview)) ? await discoverPlayerMergeCollections(adminDb, metrics) : null;
    if (!inventory) metrics.collectionDiscoveryCalls++;
    const cols = inventory?.roots ?? await adminDb.listCollections();
    const scanBudget = new MergeScanBudget(metrics);
    const reader = mergeRootAndGroupReader(adminDb, scanBudget, ["versions", "questions", "settings", ...(inventory?.nestedGroups ?? [])]);
    const snapshots: {name: string; snap: Awaited<ReturnType<typeof reader.root>>}[] = [];
    for (const col of cols) snapshots.push({name:col.id, snap:await reader.root(col)});
    const restoredAuditGuards = new Map<string, QueryDocumentSnapshot>();
    const audits = new Map((snapshots.find(x => x.name === "playerMergeAudits")?.snap.docs ?? []).map(doc => [doc.ref.path, doc]));
    if (inventory) {
      const unknownGroups = inventory.nestedGroups.filter(name => !["versions", "questions", "settings"].includes(name));
      for (const name of unknownGroups) {
        const snapshot = await reader.group(name);
        for (const doc of snapshot.docs) {
          if (doc.ref.path.split("/").length <= 2 || !(mentions(doc.data(), sourceId) || doc.ref.path.split("/").some(part => part.includes(sourceId)))) continue;
          const parent = audits.get(doc.ref.path.split("/").slice(0,2).join("/"));
          if (parent && isRestoredMergeBackup(doc, parent)) {
            restoredAuditGuards.set(parent.ref.path, parent);
            restoredAuditGuards.set(doc.ref.path, doc);
            continue;
          }
          throw new Error("Unione bloccata: riferimento in sottocollezione non migrata: " + doc.ref.path);
        }
      }
    }
    // La scansione di produzione ha individuato tre famiglie di sottocollezioni
    // che possono contenere playerId: versioni tabellini, snapshot quiz e preferenze.
    // Le versioni e gli snapshot sono archivi: non vengono riscritti o eliminati.
    // Se citano il profilo sorgente, impediamo l'eliminazione per non lasciare
    // riferimenti pendenti in un eventuale ripristino/visualizzazione storica.
    // Le preferenze utente, invece, sono dati attivi e vengono aggiornate.
    const versionSnapshots = await reader.group("versions");
    const quizSnapshots = await reader.group("questions");
    const settingsSnapshots = await reader.group("settings");
    const archivalHit = [...versionSnapshots.docs, ...quizSnapshots.docs].find(doc =>
      mentions(doc.data(), sourceId) || doc.id === sourceId || doc.id.includes(sourceId)
    );
    required(!archivalHit,
      `Unione bloccata: il profilo duplicato compare in un archivio (${archivalHit?.ref.path}). ` +
      "Occorre una migrazione dedicata che preservi le versioni dei tabellini e i quiz.");
    const settingsWithSource = settingsSnapshots.docs.filter(doc =>
      mentions(doc.data(), sourceId) || doc.id === sourceId || doc.id.includes(sourceId)
    );
    const planned: Planned[]=[];
    const rosterSource: Planned[]=[];
    const rosterTarget: Planned[]=[];
    const all = snapshots.flatMap(c=>c.snap.docs.map(d=>({collection:c.name,doc:d})));
    const plan = (ref: DocumentReference<DocumentData>, before: DocumentData, after?: DocumentData, remove=false) => {
      required(!Object.prototype.hasOwnProperty.call(before,"__create"),"Campo riservato nel documento: "+ref.path);
      if (planned.some(x=>x.ref.path===ref.path)) throw new Error("Pianificazione duplicata: "+ref.path);
      planned.push({ref,before,after,remove});
    };
    const sourceKeys = all.filter(x=>x.collection==="seasonPlayerKeys"&&x.doc.get("playerId")===sourceId);
    const targetKeys = all.filter(x=>x.collection==="seasonPlayerKeys"&&x.doc.get("playerId")===targetId);
    for (const x of all) {
      if (x.collection==="seasonPlayers" && x.doc.get("playerId")===targetId)
        rosterTarget.push({ref:x.doc.ref,before:x.doc.data()});
      if (x.collection==="seasonPlayers" && x.doc.get("playerId")===sourceId)
        rosterSource.push({ref:x.doc.ref,before:x.doc.data()});
    }
    const registryId = (x: Planned) => idOf(x.before.seasonId,x.before.playerId);
    for (const x of [...rosterSource,...rosterTarget]) {
      required(idPattern.test(String(x.before.seasonId||"")), "Stagione rosa non valida.");
      const key=all.find(y=>y.collection==="seasonPlayerKeys"&&y.doc.id===registryId(x));
      required(key && key.doc.get("seasonPlayerId")===x.ref.id && key.doc.get("playerId")===x.before.playerId && key.doc.get("seasonId")===x.before.seasonId,
        "Registro univoco incoerente: "+x.ref.path+". Correggere il registro prima dell'unione.");
    }
    required(sourceKeys.length===rosterSource.length && targetKeys.length===rosterTarget.length,
      "Chiavi registro non coerenti con le iscrizioni stagionali.");
    // Nessuna deduplicazione distruttiva di iscrizioni nella stessa stagione.
    for (const x of rosterSource) {
      required(!rosterTarget.some(y => y.before.seasonId === x.before.seasonId),
        "Iscrizioni sovrapposte nella stessa stagione: migrazione dedicata necessaria.");

    }
    const transferDocs = all.filter(x => x.collection === "seasonTransfers");
    const approvedTransfers = validateMergeTransfers(
      rosterSource.map(x => ({ id:x.ref.id, data:x.before })),
      transferDocs.map(x => ({ id:x.doc.id, data:x.doc.data() })),
      sourceId, target.competitionId,
    );
    for (const x of transferDocs) {
      if (!approvedTransfers.has(x.doc.id)) continue;
      const before = x.doc.data();
      required(!mentions(before,targetId), "Trasferimento con entrambi i profili.");
      plan(x.doc.ref,before,{...before,playerId:targetId});
    }
    const extraRefs: Array<{collection:string;ref:DocumentReference<DocumentData>;data:DocumentData}> = [];
    for (const x of all) {
      if (x.collection === "seasonTransfers" && approvedTransfers.has(x.doc.id)) continue;
      if ((x.collection==="players"||x.collection==="playerPrivateProfiles") && [sourceId,targetId].includes(x.doc.id)) continue;
      if (x.collection==="seasonPlayers" && [sourceId,targetId].includes(x.doc.get("playerId"))) continue;
      if (x.collection==="seasonPlayerKeys" && [sourceId,targetId].includes(x.doc.get("playerId"))) continue;
      if (mentions(x.doc.data(),sourceId) || x.doc.id===sourceId || x.doc.id.includes(sourceId)) {
        required(allowedCollections.has(x.collection),`Riferimento in raccolta non supportata: ${x.collection}/${x.doc.id}. Nessuna modifica eseguita.`);
        extraRefs.push({collection:x.collection,ref:x.doc.ref,data:x.doc.data()});
      }
    }
    for (const doc of settingsWithSource) {
      required(doc.id !== sourceId && !doc.id.includes(sourceId),
        "ID preferenze utente non convertibile: " + doc.ref.path);
      const before = doc.data();
      const after = rewrite(before, sourceId, targetId) as DocumentData;
      required(!mentions(before, targetId),
        "Preferenze con entrambi i profili: " + doc.ref.path + ". Verificare manualmente.");
      required(!isDeepStrictEqual(before, after), "Preferenze non convertibili: " + doc.ref.path);
      plan(doc.ref, before, after);
    }
    for(const x of rosterSource) {
      const converted = rewrite(x.before, sourceId, targetId) as DocumentData;
      plan(x.ref, x.before, {...converted, updatedAt:FieldValue.serverTimestamp()});
      const k=sourceKeys.find(y=>y.doc.id===registryId(x));
      required(k,"Chiave di origine assente.");
      plan(k.doc.ref,k.doc.data(),undefined,true);
      const newRef=adminDb.doc(`seasonPlayerKeys/${idOf(x.before.seasonId,targetId)}`);
      required(!all.some(y=>y.collection==="seasonPlayerKeys"&&y.doc.id===newRef.id),
        "Chiave di destinazione gia presente: "+newRef.id);
      planned.push({ref:newRef,before:{__create:true},after:{...k.doc.data(),seasonId:x.before.seasonId,playerId:targetId,seasonPlayerId:x.ref.id}});
    }
    for(const x of extraRefs){
      if(x.collection==="historicalPlayerSeasonStats"){
        required(x.data.playerId===sourceId && typeof x.data.seasonId==="string", "Storico non riconosciuto: "+x.ref.path);
        const newRef=adminDb.doc(`historicalPlayerSeasonStats/${x.data.seasonId}__${targetId}`);
        required(!all.some(y=>y.collection==="historicalPlayerSeasonStats"&&y.doc.id===newRef.id),
          "Storici nella stessa stagione presenti su entrambi i profili: verifica manuale necessaria.");
        plan(x.ref,x.data,undefined,true);
        planned.push({ref:newRef,before:{__create:true},after:{...x.data,playerId:targetId,updatedAt:FieldValue.serverTimestamp()}});
      }else {
        required(!x.ref.id.includes(sourceId),"ID documento contenente il vecchio playerId: "+x.ref.path);
        const converted=rewrite(x.data,sourceId,targetId) as DocumentData;
        required(!isDeepStrictEqual(converted,x.data),"Riferimento non convertibile: "+x.ref.path);
        // Un tabellino che contenga gia' entrambi i profili richiede analisi manuale.
        required(!mentions(x.data,targetId),"Documento con entrambi i profili: "+x.ref.path);
        plan(x.ref,x.data,converted);
      }
    }
    plan(targetRef,target,combineProfile(target,source));
    plan(sourceRef,source,undefined,true);
    planned.push({ref:sourceTombstone,before:{__create:true},after:{targetPlayerId:targetId,version:"v3-d2c2"}});
    let unchangedTargetPrivate = false;
    if(sourcePrivateSnap.exists){
      if(targetPrivateSnap.exists){
        const merged={...sourcePrivateSnap.data(),...targetPrivateSnap.data()};
        if (yearA == null && yearB != null) merged.birthYear = yearB;
        unchangedTargetPrivate = isDeepStrictEqual(targetPrivateSnap.data(), merged);
        if (!unchangedTargetPrivate) plan(targetPrivateRef,targetPrivateSnap.data()!,merged);
      } else planned.push({ref:targetPrivateRef,before:{__create:true},after:sourcePrivateSnap.data()!});
      plan(sourcePrivateRef,sourcePrivateSnap.data()!,undefined,true);
    }
    for (const x of planned) {
      if (!x.remove && x.after) required(!mentions(x.after, sourceId),
        "Riferimento residuo nel piano: "+x.ref.path);
    }
    required(new Set(planned.map(x => x.ref.path)).size === planned.length, "Piano duplicato.");
    required(planned.length<=180,`Troppi documenti (${planned.length}); richiede migrazione dedicata.`);
    const result={targetPlayerId:targetId,sourcePlayerId:sourceId,
      targetPlayerName:`${target.firstName??""} ${target.lastName??""}`.trim(),
      sourcePlayerName:`${source.firstName??""} ${source.lastName??""}`.trim(),
      documentsAffected:planned.length,sourceRosters:rosterSource.length,
      historicalStats:extraRefs.filter(x=>x.collection==="historicalPlayerSeasonStats").length,
      otherReferences:extraRefs.filter(x=>x.collection!=="historicalPlayerSeasonStats").length,
      userPreferences:settingsWithSource.length, transfers:approvedTransfers.size};
    const guards = [
      ...Array.from(restoredAuditGuards.values(), doc => ({ref:doc.ref,before:doc.data()})),
      {ref:targetTombstone,before:null},
      ...rosterTarget.map(x => ({ref:x.ref,before:x.before})),
      ...targetKeys.map(x => ({ref:x.doc.ref,before:x.doc.data()})),
      ...(!sourcePrivateSnap.exists ? [{ref:sourcePrivateRef,before:null}] : []),
      ...(!targetPrivateSnap.exists && !sourcePrivateSnap.exists ? [{ref:targetPrivateRef,before:null}] : []),
      ...(targetPrivateSnap.exists && (!sourcePrivateSnap.exists || unchangedTargetPrivate) ? [{ref:targetPrivateRef,before:targetPrivateSnap.data()!}] : []),
    ];
    const shadowRevision = await readShadowRevision(adminDb);
    const planDigest = mergePlanDigest(uid,targetId,sourceId,[
      ...(shadowRevision === null ? [] : [{path: SHADOW_REVISION_PATH, operation: "shadow-index-epoch", before: shadowRevision}]),
      ...planned.map(x => ({path:x.ref.path,operation:x.remove ? "delete" : x.before.__create ? "create" : "set",before:x.before})),
      ...guards.map(x => ({path:x.ref.path,operation:"read",before:x.before})),
    ]);
    if(input.action==="preview") return respond({...result,preview:true,planDigest,applyAllowed, exhaustiveInventory: inventory !== null, consistentSnapshot:false});
    required(input.planDigest===planDigest,"Dati cambiati dopo l'anteprima. Ripetere l'analisi.");
    // Rilettura atomica dei documenti interessati, con controllo anti-variazione.
    const auditRef=adminDb.collection("playerMergeAudits").doc();
    await adminDb.runTransaction(async tx=>{
      metrics.transactionAttempts++;
      metrics.checkDeadline();
      await requirePlayerMergeLock(adminDb, tx, lockToken, "apply");
      const reads=await Promise.all(planned.map(x=>tx.get(x.ref)));
      const guardReads=await Promise.all(guards.map(x=>tx.get(x.ref)));
      guards.forEach((x,i)=>required(x.before===null ? !guardReads[i].exists : guardReads[i].exists && isDeepStrictEqual(guardReads[i].data(),x.before),
        "Dati di controllo modificati: "+x.ref.path));
      planned.forEach((x,i)=>{
        const now=reads[i];
        if(x.before.__create) required(!now.exists,"Il documento da creare ora esiste: "+x.ref.path);
        else required(now.exists && isDeepStrictEqual(now.data(),x.before),
          "Dati modificati durante l'anteprima: "+x.ref.path);
      });
      const shadow = await prepareShadowIndex(adminDb, tx, shadowRevision, [sourceId, targetId]);
      metrics.checkDeadline();
      stageShadowIndex(adminDb, tx, shadow, planned.map(x => ({path: x.ref.path, after: x.remove ? null : x.after!})));
      for(const [index,x] of planned.entries()) {
        // Backup atomico server-only. Se eccede i limiti Firestore, fallisce tutta la transazione.
        tx.create(auditRef.collection("playerMergeBackupDocuments").doc(String(index)),{
          path:x.ref.path, existed:!x.before.__create,
          before:x.before.__create ? null : x.before,
          operation:x.remove ? "delete" : x.before.__create ? "create" : "set",
        });
        if(x.remove) tx.delete(x.ref);
        else if(x.before.__create) tx.create(x.ref,x.after!);
        else tx.set(x.ref,x.after!);
      }
      tx.create(auditRef,{...result,uid,planDigest,version:"v3-d2c2",at:FieldValue.serverTimestamp(),status:"completed",
        affectedPaths:planned.map(x=>x.ref.path)});
    },{maxAttempts:3});
    return respond({...result,completed:true,auditId:auditRef.id});
  }catch(e){
    if (action === "inventory-readiness") {
      const message = e instanceof Error ? e.message : "Inventario non riuscito.";
      return respond({error:message, readOnly:true, complete:false, consistentSnapshot:false, applyAllowed:false, metrics:metrics.summary()}, isMergeQuotaError(e) ? 503 : 409);
    }
    if (isMergeQuotaError(e)) return respond({error:"Quota Firestore esaurita. Verificare lo stato prima di ripetere l’operazione."},503);
    const message=e instanceof Error?e.message:"Unione non riuscita.";
    console.error("LUDI PLAYER MERGE:",message);
    return respond({error:message},409);
  } finally {
    let lockRelease = "not-acquired";
    if (lockToken) {
      try { await releasePlayerMergeLock(adminDb, lockToken); lockRelease = "released"; }
      catch (error) { lockRelease = "failed"; console.error("LUDI PLAYER MERGE: rilascio blocco fallito; verifica manuale necessaria", error); }
    }
    console.info("LUDI MERGE METRICS", JSON.stringify({action, ...metrics.summary(), lockRelease}));
  }
}
