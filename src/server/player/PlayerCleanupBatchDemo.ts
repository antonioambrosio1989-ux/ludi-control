import type { Firestore, Transaction, QueryDocumentSnapshot, DocumentSnapshot } from "firebase-admin/firestore";
import { canApplyMergeInDemo, DEMO_PROJECT } from "../../services/player/playerMergeSafety";
import { acquirePlayerMergeLock, requirePlayerMergeLock, releasePlayerMergeLock } from "../../services/player/playerMergeLock";
import { discoverPlayerMergeCollections, mergeRestoreQueries, MergeReadMetrics, MergeScanBudget, scanMergePages } from "../../services/player/playerMergeCollectionInventory";
import { hasDeletionReference } from "../../services/player/playerDeletionDiagnostic";
import { E2_COLLECTIONS } from "../../services/player/PlayerCleanupReadModel";
import { E7_MAX_CHANGES, planPlayerCleanupBatch, validateCleanupBatchIds } from "../../services/player/PlayerCleanupBatchPlan";
import { createHash } from "node:crypto";

const AUDITS="playerCleanupE7DemoAudits";
const KIND="cleanup-e7-demo-v1";
// E18: monotonic DEMO-only cache generation. It is not a sporting document,
// never holds player IDs and is not restored to an earlier generation.
export const CLEANUP_DEMO_EPOCH_PATH="playerCleanupDemoPublicEpoch/global";
function nextEpoch(snapshot:DocumentSnapshot):number {
  if(!snapshot.exists)return 1;
  const epoch:unknown=snapshot.get("epoch");
  requireThat(snapshot.get("kind")==="cleanup-e18-demo-epoch-v1"&&snapshot.get("syntheticCleanupFixture")===true&&
    typeof epoch==="number"&&Number.isSafeInteger(epoch)&&epoch>=1&&epoch<Number.MAX_SAFE_INTEGER,"E18_INVALID_EPOCH");
  return epoch+1;
}
function writeEpoch(db:Firestore,tx:Transaction,epoch:number,transition:"archive"|"restore"){
  tx.set(db.doc(CLEANUP_DEMO_EPOCH_PATH),{kind:"cleanup-e18-demo-epoch-v1",epoch,transition,syntheticCleanupFixture:true});
}
const ID=/^cleanup-e4-fixture-[a-z0-9-]{1,60}$/;
function requireThat(v:unknown,code:string):asserts v {if(!v)throw Error(code);}
function guard(db:Firestore,playerId:string) {
  requireThat(ID.test(playerId)&&Reflect.get(db,"projectId")===DEMO_PROJECT&&process.env.GCLOUD_PROJECT===DEMO_PROJECT&&
    canApplyMergeInDemo(process.env,DEMO_PROJECT)&&process.env.LUDI_PLAYER_CLEANUP_E4_DEMO==="true"&&process.env.LUDI_PLAYER_CLEANUP_E7_DEMO==="true"&&
    /^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST??""),"E7_DEMO_ONLY");
}
async function scan(db:Firestore,tx:Transaction,discovery:Awaited<ReturnType<typeof discoverPlayerMergeCollections>>,metrics:MergeReadMetrics) {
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

const batchIdOf=(ids:readonly string[])=>"batch-"+createHash("sha256").update(JSON.stringify(validateCleanupBatchIds(ids))).digest("hex");
function guardedIds(db:Firestore,ids:readonly string[]){
  const ordered=validateCleanupBatchIds(ids);
  for(const id of ordered)guard(db,id);
  return ordered;
}

/** One transaction for the whole selection, one immutable backup per unique
 * document. No production route, no production authorization. */
export async function archivePlayerBatchInDemo(db:Firestore,competitionId:string,ids:readonly string[]){
  const playerIds=guardedIds(db,ids),batchId=batchIdOf(playerIds);
  const token=await acquirePlayerMergeLock(db,"delete-demo");
  try{
    const metrics=new MergeReadMetrics(),discovery=await discoverPlayerMergeCollections(db,metrics);
    return await db.runTransaction(async tx=>{
      await requirePlayerMergeLock(db,tx,token,"delete-demo");
      const aRef=db.doc(auditPath(batchId)),graves=playerIds.map(id=>db.doc(tombstonePath(id)));
      const [epochSnapshot,...existing]=await Promise.all([tx.get(db.doc(CLEANUP_DEMO_EPOCH_PATH)),tx.get(aRef),tx.get(db.doc("playerMergeShadowIndexState/global")),...graves.map(g=>tx.get(g))]);
      const epoch=nextEpoch(epochSnapshot);
      requireThat(existing.every(d=>!d.exists),"E7_DEMO_CONFLICT");
      const docs=await scan(db,tx,discovery,metrics);
      requireThat(![...docs.keys()].some(path=>path.startsWith(aRef.path+"/")||graves.some(g=>path.startsWith(g.path+"/"))),"E7_BACKUP_CONFLICT");
      const plan=planPlayerCleanupBatch([...docs.values()].map(d=>({path:d.ref.path,data:d.data()})),competitionId,playerIds,hasDeletionReference);
      requireThat(plan.changes.every(c=>c.before.syntheticCleanupFixture===true),"E7_NON_SYNTHETIC_DOCUMENT");
      const backups=plan.changes.map((_,i)=>aRef.collection("backups").doc(String(i)));
      requireThat((await Promise.all(backups.map(b=>tx.get(b)))).every(d=>!d.exists),"E7_BACKUP_CONFLICT");
      tx.create(aRef,{kind:KIND,status:"completed",batchId,playerIds,competitionId,temporaryIds:plan.temporaryIds,
        changes:plan.changes.map(c=>({path:c.path,removed:c.after===null})),syntheticCleanupFixture:true});
      for(let i=0;i<graves.length;i++)tx.create(graves[i],{kind:KIND,playerId:playerIds[i],auditPath:aRef.path,batchId,syntheticCleanupFixture:true});
      for(let i=0;i<plan.changes.length;i++){
        const c=plan.changes[i];tx.create(backups[i],{path:c.path,before:c.before,syntheticCleanupFixture:true});
        if(c.after===null)tx.delete(db.doc(c.path));else tx.set(db.doc(c.path),c.after);
      }
      writeEpoch(db,tx,epoch,"archive");
      return {demoOnly:true as const,batchId,playerIds,appearances:plan.appearances,changedDocuments:plan.changes.length,auditPath:aRef.path};
    });
  }finally{await releasePlayerMergeLock(db,token);}
}

export async function restorePlayerBatchInDemo(db:Firestore,ids:readonly string[]){
  const playerIds=guardedIds(db,ids),batchId=batchIdOf(playerIds);
  const token=await acquirePlayerMergeLock(db,"restore-delete-demo");
  try{
    const metrics=new MergeReadMetrics(),discovery=await discoverPlayerMergeCollections(db,metrics);
    await db.runTransaction(async tx=>{
      await requirePlayerMergeLock(db,tx,token,"restore-delete-demo");
      const aRef=db.doc(auditPath(batchId)),graves=playerIds.map(id=>db.doc(tombstonePath(id)));
      const [epochSnapshot,a,shadow,...tombs]=await Promise.all([tx.get(db.doc(CLEANUP_DEMO_EPOCH_PATH)),tx.get(aRef),tx.get(db.doc("playerMergeShadowIndexState/global")),...graves.map(g=>tx.get(g))]);
      const epoch=nextEpoch(epochSnapshot);
      requireThat(!shadow.exists,"E7_RESTORE_CONFLICT");
      const stamp=a.createTime;
      requireThat(stamp&&a.updateTime?.isEqual(stamp)&&a.get("kind")===KIND&&a.get("status")==="completed"&&a.get("batchId")===batchId&&
        JSON.stringify(a.get("playerIds"))===JSON.stringify(playerIds)&&a.get("syntheticCleanupFixture")===true&&
        tombs.every((t,i)=>t.exists&&t.createTime?.isEqual(stamp)&&t.updateTime?.isEqual(stamp)&&t.get("kind")===KIND&&t.get("playerId")===playerIds[i]&&t.get("auditPath")===aRef.path&&t.get("batchId")===batchId&&t.get("syntheticCleanupFixture")===true),"E7_RESTORE_CONFLICT");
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
          b.get("syntheticCleanupFixture")===true&&b.get("before")?.syntheticCleanupFixture===true&&
          (c.removed?!d.exists:d.exists&&d.updateTime?.isEqual(stamp)),"E7_RESTORE_CONFLICT");
      }
      for(let i=0;i<entries.length;i++)tx.set(db.doc(entries[i].path),backups[i].get("before"));
      for(const g of graves)tx.delete(g);
      tx.update(aRef,{status:"restored"});
      writeEpoch(db,tx,epoch,"restore");
    });
  }finally{await releasePlayerMergeLock(db,token);}
}
