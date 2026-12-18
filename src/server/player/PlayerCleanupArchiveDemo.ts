import type { Firestore, Transaction, QueryDocumentSnapshot } from "firebase-admin/firestore";
import { canApplyMergeInDemo, DEMO_PROJECT } from "../../services/player/playerMergeSafety";
import { acquirePlayerMergeLock, requirePlayerMergeLock, releasePlayerMergeLock } from "../../services/player/playerMergeLock";
import { discoverPlayerMergeCollections, mergeRestoreQueries, MergeReadMetrics, MergeScanBudget, scanMergePages } from "../../services/player/playerMergeCollectionInventory";
import { hasDeletionReference } from "../../services/player/playerDeletionDiagnostic";
import { E2_COLLECTIONS } from "../../services/player/PlayerCleanupReadModel";
import { E4_MAX_CHANGES, planPlayerCleanupArchive } from "../../services/player/PlayerCleanupArchivePlan";

const AUDITS="playerCleanupE4DemoAudits";
const KIND="cleanup-e4-demo-v1";
const ID=/^cleanup-e4-fixture-[a-z0-9-]{1,60}$/;
function requireThat(v:unknown,code:string):asserts v {if(!v)throw Error(code);}
function guard(db:Firestore,playerId:string) {
  requireThat(ID.test(playerId)&&Reflect.get(db,"projectId")===DEMO_PROJECT&&process.env.GCLOUD_PROJECT===DEMO_PROJECT&&
    canApplyMergeInDemo(process.env,DEMO_PROJECT)&&process.env.LUDI_PLAYER_CLEANUP_E4_DEMO==="true"&&
    /^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST??""),"E4_DEMO_ONLY");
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
      requireThat(!docs.has(d.ref.path),"E4_DUPLICATE_PATH"); docs.set(d.ref.path,d);
    }
  }
  return docs;
}
const auditPath=(id:string)=>AUDITS+"/"+id;
const tombstonePath=(id:string)=>"playerMergeTombstones/"+id;

/** Explicitly test-only. Never called by an application route or production UI. */
export async function archivePlayerInDemo(db:Firestore,competitionId:string,playerId:string) {
  guard(db,playerId);
  const token=await acquirePlayerMergeLock(db,"delete-demo");
  try{
    const metrics=new MergeReadMetrics();
    const discovery=await discoverPlayerMergeCollections(db,metrics);
    return await db.runTransaction(async tx=>{
      await requirePlayerMergeLock(db,tx,token,"delete-demo");
      const [audit,grave,shadow]=await Promise.all([tx.get(db.doc(auditPath(playerId))),tx.get(db.doc(tombstonePath(playerId))),tx.get(db.doc("playerMergeShadowIndexState/global"))]);
      requireThat(!audit.exists&&!grave.exists&&!shadow.exists,"E4_DEMO_CONFLICT");
      const docs=await scan(db,tx,discovery,metrics);
      requireThat(![...docs.keys()].some(path=>path.startsWith(auditPath(playerId)+"/")||path.startsWith(tombstonePath(playerId)+"/")),"E4_BACKUP_CONFLICT");
      const plan=planPlayerCleanupArchive([...docs.values()].map(d=>({path:d.ref.path,data:d.data()})),competitionId,playerId,hasDeletionReference);
      requireThat(plan.changes.every(c=>c.before.syntheticCleanupFixture===true),"E4_NON_SYNTHETIC_DOCUMENT");
      const auditRef=db.doc(auditPath(playerId));
      const backupRefs=plan.changes.map((_,i)=>auditRef.collection("backups").doc(String(i)));
      const existing=await Promise.all(backupRefs.map(ref=>tx.get(ref)));
      requireThat(existing.every(d=>!d.exists),"E4_BACKUP_CONFLICT");
      tx.create(auditRef,{kind:KIND,status:"completed",playerId,competitionId,temporaryIds:plan.temporaryIds,
        changes:plan.changes.map(c=>({path:c.path,removed:c.after===null})),syntheticCleanupFixture:true});
      tx.create(db.doc(tombstonePath(playerId)),{kind:KIND,playerId,auditPath:auditRef.path,syntheticCleanupFixture:true});
      for(let i=0;i<plan.changes.length;i++){
        const c=plan.changes[i];
        tx.create(backupRefs[i],{path:c.path,before:c.before,syntheticCleanupFixture:true});
        if(c.after===null)tx.delete(db.doc(c.path));else tx.set(db.doc(c.path),c.after);
      }
      return {demoOnly:true as const,appearanceCount:plan.appearances,convertedReports:plan.convertedReports,changedDocuments:plan.changes.length,auditPath:auditRef.path};
    });
  }finally{await releasePlayerMergeLock(db,token);}
}

export async function restorePlayerInDemo(db:Firestore,playerId:string) {
  guard(db,playerId);
  const token=await acquirePlayerMergeLock(db,"restore-delete-demo");
  try{
    const metrics=new MergeReadMetrics(),discovery=await discoverPlayerMergeCollections(db,metrics);
    await db.runTransaction(async tx=>{
      await requirePlayerMergeLock(db,tx,token,"restore-delete-demo");
      const aRef=db.doc(auditPath(playerId)),tRef=db.doc(tombstonePath(playerId));
      const [a,t]=await Promise.all([tx.get(aRef),tx.get(tRef)]);
      const stamp=a.createTime;
      requireThat(stamp&&a.updateTime?.isEqual(stamp)&&a.get("kind")===KIND&&a.get("status")==="completed"&&a.get("playerId")===playerId&&
        a.get("syntheticCleanupFixture")===true&&t.exists&&t.createTime?.isEqual(stamp)&&t.updateTime?.isEqual(stamp)&&t.get("kind")===KIND&&t.get("playerId")===playerId&&t.get("auditPath")===aRef.path,"E4_RESTORE_CONFLICT");
      const changes:unknown=a.get("changes"),temps:unknown=a.get("temporaryIds");
      requireThat(Array.isArray(changes)&&changes.length>0&&changes.length<=E4_MAX_CHANGES&&Array.isArray(temps)&&temps.every(x=>typeof x==="string"),"E4_RESTORE_MANIFEST");
      const paths=new Set<string>();
      const entries=changes.map((c:unknown)=>{
        requireThat(c&&typeof c==="object","E4_RESTORE_MANIFEST");
        const row=c as {path?:unknown;removed?:unknown};
        requireThat(typeof row.path==="string"&&typeof row.removed==="boolean"&&!paths.has(row.path)&&
          (/^(players|playerPrivateProfiles|seasonPlayers|seasonPlayerKeys|playerIdentityKeys|matchReports|finalStageMatchReports)\/[^/]+(?:\/versions\/[^/]+)?$/.test(row.path)||row.removed===false&&/^(?:(?:lineupAdminEdits|lineupRequests|matchLineups|lineupRosterSuggestions)\/[^/]+|gamesQuizWeeks\/[^/]+\/questions\/[^/]+)$/.test(row.path)),"E4_RESTORE_MANIFEST");
        paths.add(row.path);return {path:row.path,removed:row.removed};
      });
      requireThat(paths.has("players/"+playerId),"E4_RESTORE_MANIFEST");
      const docs=await scan(db,tx,discovery,metrics);
      const storedBackups=[...docs.keys()].filter(path=>path.startsWith(aRef.path+"/backups/"));
      requireThat(storedBackups.length===entries.length,"E4_RESTORE_MANIFEST");
      for(const d of docs.values()){
        if(d.ref.path===aRef.path||d.ref.path===tRef.path||d.ref.path.startsWith(aRef.path+"/backups/")||paths.has(d.ref.path))continue;
        requireThat(![playerId,...temps].some(id=>d.ref.path.includes(id)||hasDeletionReference(d.data(),id)),"E4_RESTORE_NEW_REFERENCE");
      }
      const backups=await Promise.all(entries.map((_,i)=>tx.get(aRef.collection("backups").doc(String(i)))));
      const current=await Promise.all(entries.map(c=>tx.get(db.doc(c.path))));
      for(let i=0;i<entries.length;i++){
        const c=entries[i],b=backups[i],d=current[i];
        requireThat(b.exists&&b.createTime?.isEqual(stamp)&&b.updateTime?.isEqual(stamp)&&b.get("path")===c.path&&
          b.get("syntheticCleanupFixture")===true&&b.get("before")?.syntheticCleanupFixture===true&&
          (c.removed?!d.exists:d.exists&&d.updateTime?.isEqual(stamp)),"E4_RESTORE_CONFLICT");
      }
      for(let i=0;i<entries.length;i++)tx.set(db.doc(entries[i].path),backups[i].get("before"));
      tx.delete(tRef);tx.update(aRef,{status:"restored"});
    });
  }finally{await releasePlayerMergeLock(db,token);}
}
