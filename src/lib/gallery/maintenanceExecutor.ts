import "server-only";
import { assertPlayerWriteUnlocked, withPlayerWriteLease } from "@/src/server/player/PlayerWriteCoordination";
import { randomUUID } from "node:crypto";
import { DeleteObjectsCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import type { Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/src/lib/firebaseAdmin";
import { executeMaintenanceStep, expirySuccessor, validId, type MaintenanceJob, type MaintenanceIO } from "./maintenanceCore.mjs";

const CONFIG = "galleryMaintenanceConfig";
const LOCKS = "galleryMaintenanceLocks";
const RUNS = "galleryMaintenanceRuns";
const TOMBSTONES = "galleryMaintenanceTombstones";
const ALBUMS = "galleryAlbums";
const LEASE_MS = 10 * 60_000;
const configRef = () => adminDb.collection(CONFIG).doc("global");
const lockRef = (competitionId: string) => adminDb.collection(LOCKS).doc(competitionId);
const logRef = (job: MaintenanceJob) => adminDb.collection(RUNS).doc(job.id);
const albumRef = (albumId: string) => adminDb.collection(ALBUMS).doc(albumId);
const validCount = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
class Paused extends Error {}

// Never arm local development or previews, even when they use real credentials.
export function maintenanceArmed() {
  return process.env.VERCEL_ENV === "production" && process.env.GALLERY_MAINTENANCE_ARMED === "true";
}
function parseJob(data: Record<string, unknown> | undefined): MaintenanceJob {
  if (!data || !validId(data.id) || !validId(data.albumId) || !validId(data.competitionId) || !validId(data.seasonId) || !validId(data.successorId) || (data.leaseId !== null && !validId(data.leaseId)) || (data.phase !== "public" && data.phase !== "private" && data.phase !== "metadata") || !validCount(data.leaseUntil) || !validCount(data.startedAt) || !validCount(data.objects) || !validCount(data.bytes) || !validCount(data.photos)) throw new Error("INVALID_MAINTENANCE_JOB");
  return {id:data.id,albumId:data.albumId,competitionId:data.competitionId,seasonId:data.seasonId,successorId:data.successorId,phase:data.phase,leaseId:data.leaseId,leaseUntil:data.leaseUntil,startedAt:data.startedAt,objects:data.objects,bytes:data.bytes,photos:data.photos};
}
async function requireEnabled(tx: Transaction) {
  if (!maintenanceArmed() || (await tx.get(configRef())).get("enabled") !== true) throw new Paused("MAINTENANCE_DISABLED");
}
async function readSeasons(tx: Transaction, competitionId: string) {
  const ss = await tx.get(adminDb.collection("seasons").where("competitionId", "==", competitionId));
  return ss.docs.map(s => ({...s.data(), id:s.id}));
}
async function verified(tx: Transaction, expected: MaintenanceJob) {
  await requireEnabled(tx);
  const lock = await tx.get(lockRef(expected.competitionId));
  const job = parseJob(lock.data());
  if (job.id !== expected.id || job.albumId !== expected.albumId || job.competitionId !== expected.competitionId || job.leaseId !== expected.leaseId || !job.leaseId || job.leaseUntil <= Date.now() || job.phase !== expected.phase) throw new Error("LEASE_CHANGED");
  const album = await tx.get(albumRef(job.albumId));
  const seasons = await readSeasons(tx, job.competitionId);
  if (!album.exists || expirySuccessor({...album.data(),id:album.id},seasons,Date.now(),job.id) !== job.successorId) throw new Error("SEASON_OR_ALBUM_CHANGED");
  return job;
}
function writeProgress(tx: Transaction, job: MaintenanceJob, status: string) {
  tx.set(lockRef(job.competitionId),job);
  tx.set(logRef(job),{...job,status,updatedAt:Date.now(),error:null},{merge:true});
}
async function claim(competitionId: string, requestedAlbumId: string): Promise<MaintenanceJob | null> {
  if (!validId(competitionId) || !validId(requestedAlbumId)) return null;
  const leaseId = randomUUID();
  return adminDb.runTransaction(async tx => {
    await requireEnabled(tx);
    const lock = await tx.get(lockRef(competitionId));
    const previous = lock.exists ? parseJob(lock.data()) : null;
    if (previous && (previous.competitionId !== competitionId || previous.albumId !== requestedAlbumId || previous.leaseUntil > Date.now())) return null;
    const album = await tx.get(albumRef(requestedAlbumId));
    const seasons = await readSeasons(tx,competitionId);
    const tombstone = await tx.get(adminDb.collection(TOMBSTONES).doc(requestedAlbumId));
    if (!album.exists || album.get("competitionId") !== competitionId || tombstone.exists) return null;
    const successorId = expirySuccessor({...album.data(),id:album.id},seasons,Date.now(),previous?.id??null);
    if (!successorId || (previous && (previous.successorId !== successorId || previous.seasonId !== album.get("seasonId")))) return null;
    const now = Date.now();
    const job: MaintenanceJob = previous ? {...previous,leaseId,leaseUntil:now+LEASE_MS} : {id:randomUUID(),albumId:album.id,competitionId,seasonId:String(album.get("seasonId")),successorId,phase:"public",leaseId,leaseUntil:now+LEASE_MS,startedAt:now,objects:0,bytes:0,photos:0};
    if (!previous) tx.update(album.ref,{status:"maintenanceDeleting",maintenanceJobId:job.id});
    writeProgress(tx,job,"running");
    return job;
  });
}
async function release(job: MaintenanceJob, status: "paused"|"pending"|"error", error: string | null = null) {
  // A failed/possibly still in-flight R2 request retains its lease until timeout.
  // The competition lock itself never expires; only the execution lease does.
  await adminDb.runTransaction(async tx => {
    const ref=lockRef(job.competitionId),snap=await tx.get(ref);
    if (!snap.exists || snap.get("id") !== job.id || snap.get("leaseId") !== job.leaseId) return;
    const current=parseJob(snap.data());
    const next=status==="error"?current:{...current,leaseId:null,leaseUntil:0};
    tx.set(ref,next);
    tx.set(logRef(next),{...next,status,updatedAt:Date.now(),error},{merge:true});
  });
}
function r2Configuration() {
  const {R2_PRIVATE_BUCKET:privateBucket,R2_PUBLIC_BUCKET:publicBucket,R2_ENDPOINT:endpoint,R2_ACCESS_KEY_ID:accessKeyId,R2_SECRET_ACCESS_KEY:secretAccessKey}=process.env;
  if (!privateBucket || !publicBucket || privateBucket===publicBucket || !endpoint || !accessKeyId || !secretAccessKey) throw new Error("R2_CONFIG_INVALID");
  return {privateBucket,publicBucket,endpoint,accessKeyId,secretAccessKey};
}
function buildIO(client: S3Client, cfg: ReturnType<typeof r2Configuration>): MaintenanceIO {
  const bucket=(kind: "public"|"private")=>kind==="public"?cfg.publicBucket:cfg.privateBucket;
  return {
    async assertReady(job) { await adminDb.runTransaction(async tx=>{ await verified(tx,job); }); },
    async list(kind,prefix) {
      const page=await client.send(new ListObjectsV2Command({Bucket:bucket(kind),Prefix:prefix,MaxKeys:300}),{abortSignal:AbortSignal.timeout(8000)});
      return {objects:(page.Contents??[]).map(o=>({key:o.Key??"",bytes:o.Size??-1})),truncated:page.IsTruncated===true};
    },
    async remove(kind,keys) {
      const result=await client.send(new DeleteObjectsCommand({Bucket:bucket(kind),Delete:{Objects:keys.map(Key=>({Key})),Quiet:false}}),{abortSignal:AbortSignal.timeout(8000)});
      if (result.Errors?.length) throw new Error("R2_PARTIAL_DELETE");
      const removed=new Set((result.Deleted??[]).map(o=>o.Key));
      if (keys.some(key=>!removed.has(key))) throw new Error("R2_DELETE_NOT_CONFIRMED");
    },
    async advance(expected,delta) {
      return adminDb.runTransaction(async tx=>{
        const job=await verified(tx,expected);
        const next={...job,phase:delta.phase,objects:job.objects+delta.objects,bytes:job.bytes+delta.bytes};
        writeProgress(tx,next,"running");return {job:next,done:false};
      });
    },
    async deleteMetadata(expected) {
      return adminDb.runTransaction(async tx=>{
        const job=await verified(tx,expected),album=albumRef(job.albumId);
        const photos=await tx.get(album.collection("photos").limit(200));
        if (!photos.empty) {
          for (const photo of photos.docs) tx.delete(photo.ref);
          const next={...job,photos:job.photos+photos.size};
          writeProgress(tx,next,"running");return {job:next,done:false};
        }
        // Tombstone prevents reuse of an expired album's immutable R2 prefix.
        const tombstone=adminDb.collection(TOMBSTONES).doc(job.albumId);
        tx.create(tombstone,{albumId:job.albumId,competitionId:job.competitionId,seasonId:job.seasonId,successorId:job.successorId,jobId:job.id,deletedAt:Date.now()});
        tx.delete(album);tx.delete(lockRef(job.competitionId));
        const next={...job,leaseId:null,leaseUntil:0};
        tx.set(logRef(job),{...next,status:"completed",updatedAt:Date.now(),finishedAt:Date.now(),error:null},{merge:true});
        return {job:next,done:true};
      });
    },
  };
}

export async function maintenanceStatus() {
  const [config,locks,logs]=await Promise.all([configRef().get(),adminDb.collection(LOCKS).get(),adminDb.collection(RUNS).orderBy("startedAt","desc").limit(15).get()]);
  return {armed:maintenanceArmed(),enabled:config.get("enabled")===true,locks:locks.docs.map(d=>({competitionId:d.id,albumId:d.get("albumId"),phase:d.get("phase"),leaseUntil:d.get("leaseUntil"),objects:d.get("objects"),photos:d.get("photos")})),logs:logs.docs.map(d=>({id:d.id,competitionId:d.get("competitionId"),albumId:d.get("albumId"),seasonId:d.get("seasonId"),successorId:d.get("successorId"),status:d.get("status"),startedAt:d.get("startedAt"),updatedAt:d.get("updatedAt"),objects:d.get("objects"),bytes:d.get("bytes"),photos:d.get("photos"),error:d.get("error")??null}))};
}
export async function setMaintenanceEnabled(enabled: boolean, uid: string) {
  if (!maintenanceArmed()) throw new Paused("MAINTENANCE_NOT_ARMED");
  await adminDb.runTransaction(async tx => {
    await assertPlayerWriteUnlocked(adminDb,tx);
    tx.set(configRef(),{enabled,updatedAt:Date.now(),updatedBy:uid},{merge:true});
  });
}
export async function runMaintenance() {
  if (!maintenanceArmed() || (await configRef().get()).get("enabled")!==true) return {mode:"DISABLED",completed:0,steps:0,errors:0};
  return withPlayerWriteLease(adminDb,"gallery-maintenance",runMaintenanceUnlocked);
}
async function runMaintenanceUnlocked() {
  if (!maintenanceArmed() || (await configRef().get()).get("enabled")!==true) return {mode:"DISABLED",completed:0,steps:0,errors:0};
  const cfg=r2Configuration();
  const client=new S3Client({region:"auto",endpoint:cfg.endpoint,forcePathStyle:true,credentials:{accessKeyId:cfg.accessKeyId,secretAccessKey:cfg.secretAccessKey},maxAttempts:2});
  const deadline=Date.now()+40_000;
  let completed=0,steps=0,errors=0;
  try {
    const [locks,ss,aa]=await Promise.all([adminDb.collection(LOCKS).get(),adminDb.collection("seasons").get(),adminDb.collection(ALBUMS).get()]);
    const seasons=ss.docs.map(s=>({...s.data(),id:s.id}));
    const work:{competitionId:string;albumId:string}[]=[];
    // Existing jobs are always tried before new albums. All claims revalidate in a transaction.
    for (const lock of locks.docs) {
      const albumId=lock.get("albumId");
      if (validId(lock.id)&&validId(albumId)) work.push({competitionId:lock.id,albumId});
    }
    for (const a of aa.docs) {
      const album={...a.data(),id:a.id};
      const competitionId=a.get("competitionId");
      if (validId(competitionId)&&expirySuccessor(album,seasons)) work.push({competitionId,albumId:a.id});
    }
    const io=buildIO(client,cfg);
    for (const item of work) {
      if (Date.now()+15_000>=deadline||steps>=40) break;
      let job: MaintenanceJob | null=null;
      try {
        job=await claim(item.competitionId,item.albumId);
        if (!job) continue;
        let done=false;
        while (!done&&Date.now()+15_000<deadline&&steps<40) {
          const result=await executeMaintenanceStep(job,io);job=result.job;done=result.done;steps++;
        }
        if (done) completed++;
        else await release(job,"pending");
      } catch(error) {
        if (error instanceof Paused) {
          if (job) await release(job,"paused");
          break;
        }
        errors++;
        if (job) await release(job,"error", "OPERAZIONE_INTERROTTA_RIPRENDIBILE");
        // No stack trace, bucket keys or credentials are returned to clients.
        console.error("Gallery maintenance step failed",error instanceof Error?error.name:"Unknown");
      }
    }
    return {mode:"MAINTENANCE",completed,steps,errors};
  } finally {client.destroy();}
}
