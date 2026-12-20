import type { Firestore, Transaction, QueryDocumentSnapshot, DocumentSnapshot } from "firebase-admin/firestore";
import { mergePlanDigest } from "../../services/player/playerMergeSafety";
import { acquireFinalLock, requireFinalLock, releaseFinalLock, assertFinalContext, assertApproval, type FinalContext } from "./PlayerCleanupMaintenanceGate";
import { mergeRestoreQueries, MergeReadMetrics, MergeScanBudget, scanMergePages } from "../../services/player/playerMergeCollectionInventory";
import { hasDeletionReference } from "../../services/player/playerDeletionDiagnostic";
import { E2_COLLECTIONS } from "../../services/player/PlayerCleanupReadModel";
import { E7_MAX_CHANGES, planPlayerCleanupBatch, validateCleanupBatchIds } from "../../services/player/PlayerCleanupBatchPlan";
import type { CollectionReference } from "firebase-admin/firestore";
import { createHash } from "node:crypto";
import { assertAutonomousJobIds, authorizeArchiveJobCommit, authorizeRestoreJobCommit } from "./PlayerCleanupAutonomousJobs";

const AUDITS="playerCleanupFinalAudits";
const KIND="cleanup-final-v1";
export const FINAL_EPOCH_PATH="playerCleanupPublicEpoch/global";
function nextEpoch(snapshot:DocumentSnapshot):number {
  const epoch:unknown=snapshot.get("epoch");
  requireThat(snapshot.exists&&snapshot.get("kind")==="cleanup-public-epoch-v1"&&
    typeof epoch==="number"&&Number.isSafeInteger(epoch)&&epoch>=1&&epoch<Number.MAX_SAFE_INTEGER,"FINAL_INVALID_EPOCH");
  return epoch+1;
}
function writeEpoch(db:Firestore,tx:Transaction,epoch:number,transition:"archive"|"restore"){
  tx.set(db.doc(FINAL_EPOCH_PATH),{kind:"cleanup-public-epoch-v1",epoch,transition});
}
function requireThat(v:unknown,code:string):asserts v {if(!v)throw Error(code);}
function fixtureAllowed(ctx:FinalContext,data:unknown){return ctx.mode==="production" ? data!==true : data===true;}
function guard(db:Firestore,ctx:FinalContext,playerIds:readonly string[]) {
  assertFinalContext(db,ctx);
  if(ctx.mode==="demo")requireThat(playerIds.every(id=>/^cleanup-e4-fixture-[a-z0-9-]{1,60}$/.test(id)),"FINAL_SYNTHETIC_ONLY");
}
function remaining(start:number){requireThat(Date.now()-start<15*60*1000,"FINAL_DISCOVERY_TIMEOUT");}
// Full namespace traversal including missing ancestors. No claim of atomic namespace
// discovery: a separately enforced maintenance stop is mandatory for mutation.
async function boundedMap<T,R>(
  items:readonly T[],
  concurrency:number,
  operation:(item:T)=>Promise<R>
):Promise<R[]>{
  const results:R[]=new Array(items.length);
  let cursor=0;
  let failed=false;
  let failure:unknown;

  async function worker(){
    while(!failed&&cursor<items.length){
      const index=cursor++;
      try{
        results[index]=await operation(items[index]);
      }catch(error){
        failed=true;
        failure=error;
      }
    }
  }

  await Promise.all(
    Array.from(
      {length:Math.min(concurrency,items.length)},
      ()=>worker()
    )
  );

  if(failed)throw failure;
  return results;
}

async function discoverFinal(db:Firestore){
  const start=Date.now();
  const roots=await db.listCollections();

  let level=roots;
  let visited=0;
  let refsSeen=0;

  const groups=new Set<string>();
  const seenPaths=new Set<string>();

  for(let depth=0;level.length;depth++){
    remaining(start);

    const uniqueCollections=
      new Map<string,CollectionReference>();

    for(const col of level){
      requireThat(
        col.path.split("/").length===depth*2+1,
        "FINAL_INVALID_COLLECTION_DEPTH"
      );

      if(!uniqueCollections.has(col.path)){
        uniqueCollections.set(col.path,col);
      }
    }

    const duplicates=level.length-uniqueCollections.size;

    if(duplicates>0){
      console.log(
        "FINAL duplicate collection paths:",
        duplicates,
        "- exact paths deduplicated"
      );
    }

    level=[...uniqueCollections.values()];

    requireThat(
      depth<12&&visited+level.length<=2000,
      "FINAL_NAMESPACE_LIMIT"
    );

    for(const col of level){
      requireThat(
        !seenPaths.has(col.path),
        "FINAL_DUPLICATE_COLLECTION"
      );

      seenPaths.add(col.path);

      if(col.path.includes("/")){
        groups.add(col.id);
      }
    }

    const batches=await boundedMap(
      level,
      12,
      async col=>{
        remaining(start);

        const refs=await col.listDocuments();

        refsSeen+=refs.length;

        requireThat(
          refsSeen<=20000,
          "FINAL_REFERENCE_LIMIT"
        );

        remaining(start);
        return refs;
      }
    );

    visited+=level.length;

    const allReferences=batches.flat();

    const references=[
      ...new Map(
        allReferences.map(ref=>[ref.path,ref] as const)
      ).values()
    ];

    if(references.length!==allReferences.length){
      console.log(
        "FINAL duplicate document paths:",
        allReferences.length-references.length,
        "- exact paths deduplicated"
      );
    }

    let processed=0;
    let childCount=0;

    const children=await boundedMap(
      references,
      32,
      async ref=>{
        remaining(start);

        const collections=await ref.listCollections();

        childCount+=collections.length;

        requireThat(
          visited+childCount<=2000,
          "FINAL_NAMESPACE_LIMIT"
        );

        processed++;

        if(processed%500===0){
          console.log(
            "FINAL discovery:",
            processed,
            "/",
            references.length,
            "references at depth",
            depth
          );
        }

        remaining(start);

        return collections;
      }
    );

    level=children.flat();

    console.log(
      "FINAL inventory:",
      visited,
      "collections,",
      refsSeen,
      "references,",
      level.length,
      "pending collections"
    );
  }

  remaining(start);

  return {
    roots,
    nestedGroups:[...groups]
  };
}
async function scan(db:Firestore,tx:Transaction|undefined,discovery:Awaited<ReturnType<typeof discoverFinal>>,metrics:MergeReadMetrics) {
  const groups=new Set(discovery.nestedGroups),roots=new Map(discovery.roots.map(c=>[c.id,c]));
  // Include known empty roots as transactional reads, but never claim namespace discovery is atomic.
  for(const name of E2_COLLECTIONS) if(!roots.has(name))roots.set(name,db.collection(name));
  groups.add("versions");
  const docs=new Map<string,QueryDocumentSnapshot>();
  const budget=new MergeScanBudget(metrics);
  for(const query of mergeRestoreQueries(db,[...roots.values()],[...groups])){
    for await(const page of scanMergePages(query,budget,tx))for(const d of page){
      requireThat(!docs.has(d.ref.path),"E7_DUPLICATE_PATH"); docs.set(d.ref.path,d);
    }
  }
  return docs;
}
const auditPath=(id:string)=>AUDITS+"/"+id;
const tombstonePath=(id:string)=>"playerMergeTombstones/"+id;

export const batchIdOf=(ids:readonly string[])=>"batch-"+createHash("sha256").update(JSON.stringify(validateCleanupBatchIds(ids))).digest("hex");
function guardedIds(db:Firestore,ctx:FinalContext,ids:readonly string[]){
  const ordered=validateCleanupBatchIds(ids);
  guard(db,ctx,ordered);
  return ordered;
}

function digestPlan(plan:ReturnType<typeof planPlayerCleanupBatch>){
 return mergePlanDigest("cleanup-final",plan.competitionId,JSON.stringify(plan.playerIds),
  plan.changes.map(c=>({path:c.path,operation:c.after===null?"delete":"set",before:{before:c.before,after:c.after}})));
}
export async function prepareFinal(db:Firestore,ctx:FinalContext,competitionId:string,ids:readonly string[]){
 return prepareFinalCore(db,ctx,competitionId,guardedIds(db,ctx,ids));
}
export async function prepareArchiveFinalForJob(db:Firestore,competitionId:string,ids:readonly string[]){
 const playerIds=validateCleanupBatchIds(ids),ctx={mode:assertAutonomousJobIds(db,playerIds)};
 return prepareFinalCore(db,ctx,competitionId,playerIds);
}
async function prepareFinalCore(db:Firestore,ctx:FinalContext,competitionId:string,playerIds:string[]){
 const discovery=await discoverFinal(db);
 const docs=await scan(db,undefined,discovery,new MergeReadMetrics());
 const plan=planPlayerCleanupBatch([...docs.values()].map(d=>({path:d.ref.path,data:d.data()})),competitionId,playerIds,hasDeletionReference);
 requireThat(plan.changes.every(c=>fixtureAllowed(ctx,c.before.syntheticCleanupFixture)),"FINAL_NON_SYNTHETIC");
 return {batchId:batchIdOf(playerIds),competitionId,playerIds,appearances:plan.appearances,
  changedDocuments:plan.changes.length,digest:digestPlan(plan),diagnosticOnly:true,productionWriteAuthorized:false};
}
export async function archiveFinal(db:Firestore,ctx:FinalContext,competitionId:string,ids:readonly string[],digest:string){
  const playerIds=guardedIds(db,ctx,ids),batchId=batchIdOf(playerIds);
  const token=await acquireFinalLock(db,ctx,"archive",digest);
  try{return await archiveWithLock(db,ctx,competitionId,playerIds,batchId,digest,token);}
  finally{await releaseFinalLock(db,ctx,token);}
}

// Emulator only: a claimed autonomous job already owns the shared mutex.
// Never release it in a finally block; success is atomic with data and job state.
export async function archiveFinalForJob(db:Firestore,jobId:string,token:string,competitionId:string,ids:readonly string[],digest:string){
  const playerIds=validateCleanupBatchIds(ids),ctx={mode:assertAutonomousJobIds(db,playerIds)};
  return archiveWithLock(db,ctx,competitionId,playerIds,batchIdOf(playerIds),digest,token,jobId);
}
async function archiveWithLock(db:Firestore,ctx:FinalContext,competitionId:string,playerIds:string[],batchId:string,digest:string,token:string,jobId?:string){
    const discovery=await discoverFinal(db),metrics=new MergeReadMetrics();
    return await db.runTransaction(async tx=>{
      const completeJob=jobId!==undefined
        ? await authorizeArchiveJobCommit(db,tx,jobId,token,{action:"archive",competitionId,playerIds,planDigest:digest})
        : undefined;
      if(!completeJob)await requireFinalLock(db,ctx,tx,token,"archive",digest);
      const aRef=db.doc(auditPath(batchId)),graves=playerIds.map(id=>db.doc(tombstonePath(id)));
      const [epochSnapshot,...existing]=await Promise.all([tx.get(db.doc(FINAL_EPOCH_PATH)),tx.get(aRef),tx.get(db.doc("playerMergeShadowIndexState/global")),...graves.map(g=>tx.get(g))]);
      const epoch=nextEpoch(epochSnapshot);
      requireThat(existing.every(d=>!d.exists),"E7_DEMO_CONFLICT");
      const docs=await scan(db,tx,discovery,metrics);
      requireThat(![...docs.keys()].some(path=>path.startsWith(aRef.path+"/")||graves.some(g=>path.startsWith(g.path+"/"))),"E7_BACKUP_CONFLICT");
      const plan=planPlayerCleanupBatch([...docs.values()].map(d=>({path:d.ref.path,data:d.data()})),competitionId,playerIds,hasDeletionReference);
      requireThat(plan.changes.every(c=>fixtureAllowed(ctx,c.before.syntheticCleanupFixture)),"FINAL_NON_SYNTHETIC");
      requireThat(digestPlan(plan)===digest,"FINAL_PLAN_CHANGED");
      const backups=plan.changes.map((_,i)=>aRef.collection("backups").doc(String(i)));
      requireThat((await Promise.all(backups.map(b=>tx.get(b)))).every(d=>!d.exists),"E7_BACKUP_CONFLICT");
      if(completeJob)requireThat(assertAutonomousJobIds(db,playerIds)===ctx.mode,"AUTONOMOUS_SCOPE_CHANGED");
      else assertApproval(db,ctx,"archive",digest);
      tx.create(aRef,{kind:KIND,status:"completed",batchId,playerIds,competitionId,temporaryIds:plan.temporaryIds,
        approvalDigest:digest,maintenanceApproval:ctx.approval??null,changes:plan.changes.map(c=>({path:c.path,removed:c.after===null})),syntheticCleanupFixture:ctx.mode==="demo"});
      for(let i=0;i<graves.length;i++)tx.create(graves[i],{kind:KIND,playerId:playerIds[i],auditPath:aRef.path,batchId,syntheticCleanupFixture:ctx.mode==="demo"});
      for(let i=0;i<plan.changes.length;i++){
        const c=plan.changes[i];tx.create(backups[i],{path:c.path,before:c.before,syntheticCleanupFixture:ctx.mode==="demo"});
        if(c.after===null)tx.delete(db.doc(c.path));else tx.set(db.doc(c.path),c.after);
      }
      writeEpoch(db,tx,epoch,"archive");
      completeJob?.({batchId,epoch,changedDocuments:plan.changes.length});
      return {demoOnly:jobId!==undefined||ctx.mode==="demo",batchId,playerIds,appearances:plan.appearances,changedDocuments:plan.changes.length,auditPath:aRef.path};
    });
}


// Read-only validation shared by both legacy maintenance and the autonomous
// restore transaction. The preliminary scan is not an authorization to write.
async function readRestorePlan(db:Firestore,ctx:FinalContext,tx:Transaction,discovery:Awaited<ReturnType<typeof discoverFinal>>,metrics:MergeReadMetrics,
  playerIds:string[],batchId:string,competitionId?:string){
      const aRef=db.doc(auditPath(batchId)),graves=playerIds.map(id=>db.doc(tombstonePath(id)));
      const [epochSnapshot,a,shadow,...tombs]=await Promise.all([tx.get(db.doc(FINAL_EPOCH_PATH)),tx.get(aRef),tx.get(db.doc("playerMergeShadowIndexState/global")),...graves.map(g=>tx.get(g))]);
      const epoch=nextEpoch(epochSnapshot);
      requireThat(!shadow.exists,"E7_RESTORE_CONFLICT");
      const stamp=a.createTime;
      requireThat(stamp&&a.updateTime?.isEqual(stamp)&&a.get("kind")===KIND&&a.get("status")==="completed"&&a.get("batchId")===batchId&&
        JSON.stringify(a.get("playerIds"))===JSON.stringify(playerIds)&&fixtureAllowed(ctx,a.get("syntheticCleanupFixture"))&&
        tombs.every((t,i)=>t.exists&&t.createTime?.isEqual(stamp)&&t.updateTime?.isEqual(stamp)&&t.get("kind")===KIND&&t.get("playerId")===playerIds[i]&&t.get("auditPath")===aRef.path&&t.get("batchId")===batchId&&fixtureAllowed(ctx,t.get("syntheticCleanupFixture"))),"E7_RESTORE_CONFLICT");
      if(competitionId!==undefined)requireThat(a.get("competitionId")===competitionId,"FINAL_RESTORE_COMPETITION_MISMATCH");
      const changes:unknown=a.get("changes"),temps:unknown=a.get("temporaryIds");
      requireThat(Array.isArray(changes)&&changes.length>0&&changes.length<=E7_MAX_CHANGES&&Array.isArray(temps)&&temps.every(x=>typeof x==="string"&&x.length>0),"E7_RESTORE_MANIFEST");
      const paths=new Set<string>();
      const entries=changes.map((c:unknown)=>{
        requireThat(c&&typeof c==="object","E7_RESTORE_MANIFEST");
        const row=c as {path?:unknown;removed?:unknown};
        requireThat(typeof row.path==="string"&&typeof row.removed==="boolean"&&!paths.has(row.path)&&
          (/^(players|playerPrivateProfiles|seasonPlayers|seasonPlayerKeys|playerIdentityKeys)\/[^/]+$|^(matchReports|finalStageMatchReports)\/[^/]+(?:\/versions\/[^/]+)?$/.test(row.path)||row.removed===false&&/^(?:(?:lineupAdminEdits|lineupRequests|matchLineups|lineupRosterSuggestions)\/[^/]+|gamesQuizWeeks\/[^/]+\/questions\/[^/]+)$/.test(row.path)),"E7_RESTORE_MANIFEST");
        paths.add(row.path);return {path:row.path,removed:row.removed};
      });
      requireThat(playerIds.every(id=>entries.some(e=>e.path==="players/"+id&&e.removed)),"E7_RESTORE_MANIFEST");
      const docs=await scan(db,tx,discovery,metrics);
      const storedBackups=[...docs.keys()].filter(path=>path.startsWith(aRef.path+"/backups/"));
      requireThat(storedBackups.length===entries.length,"E7_RESTORE_MANIFEST");
      const references=[...playerIds,...temps,...entries.filter(e=>e.removed).map(e=>e.path.split("/")[1])];
      for(const d of docs.values()){
        if(d.ref.path===aRef.path||graves.some(g=>d.ref.path===g.path)||d.ref.path.startsWith(aRef.path+"/backups/")||paths.has(d.ref.path))continue;
        // A newly created SeasonPlayer key can hide its player ID in base64url.
        const parts=d.ref.path.split("/");
        if(parts.at(-2)==="seasonPlayerKeys"){
          const key=parts.at(-1)!;
          requireThat(key.startsWith("sp_"),"E7_RESTORE_REGISTRY_INVALID");
          const tuple:unknown=JSON.parse(Buffer.from(key.slice(3),"base64url").toString("utf8"));
          requireThat(Array.isArray(tuple)&&tuple.length===2&&tuple.every(x=>typeof x==="string")&&Buffer.from(JSON.stringify(tuple)).toString("base64url")===key.slice(3),"E7_RESTORE_REGISTRY_INVALID");
          requireThat(!playerIds.includes(tuple[1]),"E7_RESTORE_NEW_REFERENCE");
        }
        requireThat(!references.some(id=>d.ref.path.includes(id)||hasDeletionReference(d.data(),id)),"E7_RESTORE_NEW_REFERENCE");
      }
      const backups=await Promise.all(entries.map((_,i)=>tx.get(aRef.collection("backups").doc(String(i)))));
      const current=await Promise.all(entries.map(c=>tx.get(db.doc(c.path))));
      for(let i=0;i<entries.length;i++){
        const c=entries[i],b=backups[i],d=current[i];
        requireThat(b.exists&&b.createTime?.isEqual(stamp)&&b.updateTime?.isEqual(stamp)&&b.get("path")===c.path&&
          fixtureAllowed(ctx,b.get("syntheticCleanupFixture"))&&fixtureAllowed(ctx,b.get("before")?.syntheticCleanupFixture)&&
          (c.removed?!d.exists:d.exists&&d.updateTime?.isEqual(stamp)),"E7_RESTORE_CONFLICT");
      }
      return {aRef,graves,epoch,a,stamp,tombs,entries,backups,current};
}

// Bind the exact immutable audit, tombstones, backup contents, and matching
// archived document states. The epoch is deliberately not part of this digest:
// an unrelated successful operation need not invalidate an otherwise valid restore.
function restorePlanDigest(plan:Awaited<ReturnType<typeof readRestorePlan>>,competitionId:string,playerIds:string[]){
  const stamp={seconds:plan.stamp.seconds,nanoseconds:plan.stamp.nanoseconds};
  return mergePlanDigest("cleanup-restore-autonomous-v1",competitionId,JSON.stringify(playerIds),[
    {path:plan.aRef.path,operation:"restore-audit",before:{stamp,data:plan.a.data()}},
    ...plan.tombs.map(t=>({path:t.ref.path,operation:"restore-tombstone",before:t.data()})),
    ...plan.entries.map((c,i)=>({path:c.path,operation:"restore-document",before:{
      removed:c.removed,backupPath:plan.backups[i].ref.path,backup:plan.backups[i].data(),
      current:plan.current[i].exists?plan.current[i].data():null
    }}))
  ]);
}
export async function prepareRestoreFinalForJob(db:Firestore,competitionId:string,ids:readonly string[]){
  const playerIds=validateCleanupBatchIds(ids),ctx={mode:assertAutonomousJobIds(db,playerIds)},batchId=batchIdOf(playerIds);
  const discovery=await discoverFinal(db);
  return db.runTransaction(async tx=>{
    const plan=await readRestorePlan(db,ctx,tx,discovery,new MergeReadMetrics(),playerIds,batchId,competitionId);
    return {batchId,competitionId,playerIds,changedDocuments:plan.entries.length,
      digest:restorePlanDigest(plan,competitionId,playerIds),diagnosticOnly:true,productionWriteAuthorized:false};
  });
}
function applyRestore(db:Firestore,ctx:FinalContext,tx:Transaction,plan:Awaited<ReturnType<typeof readRestorePlan>>){
  for(let i=0;i<plan.entries.length;i++)tx.set(db.doc(plan.entries[i].path),plan.backups[i].get("before"));
  for(const g of plan.graves)tx.delete(g);
  tx.update(plan.aRef,{status:"restored",restoreApproval:ctx.approval??null});
  writeEpoch(db,tx,plan.epoch,"restore");
}

export async function restoreFinal(db:Firestore,ctx:FinalContext,ids:readonly string[]){
  const playerIds=guardedIds(db,ctx,ids),batchId=batchIdOf(playerIds);
  const token=await acquireFinalLock(db,ctx,"restore",batchId);
  try{
    const discovery=await discoverFinal(db),metrics=new MergeReadMetrics();
    await db.runTransaction(async tx=>{
      await requireFinalLock(db,ctx,tx,token,"restore",batchId);
      const plan=await readRestorePlan(db,ctx,tx,discovery,metrics,playerIds,batchId);
      assertApproval(db,ctx,"restore",batchId);
      applyRestore(db,ctx,tx,plan);
    });
  }finally{await releaseFinalLock(db,ctx,token);}
}

// Synthetic fixtures and emulator only. The worker's mutex is held until the
// actual restore, audit state, epoch and job commit succeed in ONE transaction.
export async function restoreFinalForJob(db:Firestore,jobId:string,token:string,competitionId:string,ids:readonly string[],digest:string){
  const playerIds=validateCleanupBatchIds(ids),ctx={mode:assertAutonomousJobIds(db,playerIds)},batchId=batchIdOf(playerIds);
  const discovery=await discoverFinal(db);
  return db.runTransaction(async tx=>{
    const completeJob=await authorizeRestoreJobCommit(db,tx,jobId,token,{action:"restore",competitionId,playerIds,planDigest:digest});
    const plan=await readRestorePlan(db,ctx,tx,discovery,new MergeReadMetrics(),playerIds,batchId,competitionId);
    requireThat(restorePlanDigest(plan,competitionId,playerIds)===digest,"FINAL_RESTORE_PLAN_CHANGED");
    requireThat(assertAutonomousJobIds(db,playerIds)===ctx.mode,"AUTONOMOUS_SCOPE_CHANGED");
    applyRestore(db,ctx,tx,plan);
    completeJob({batchId,changedDocuments:plan.entries.length,epoch:plan.epoch});
  });
}
