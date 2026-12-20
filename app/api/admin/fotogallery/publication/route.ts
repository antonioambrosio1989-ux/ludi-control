import "server-only";
import { withPlayerWriteLease } from "@/src/server/player/PlayerWriteCoordination";
import { playerWriteMaintenanceResponse } from "@/src/lib/playerWriteMaintenanceResponse";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { CopyObjectCommand, DeleteObjectCommand, HeadObjectCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { FieldPath, FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/src/lib/firebaseAdmin";
import { requireAdminApi } from "@/src/lib/requireAdminApi";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 45;
const PAGE = 10;
const LEASE_MS = 120_000;
const variants = ["thumb", "preview"] as const;
const validId = (v: unknown): v is string => typeof v === "string" && /^[a-zA-Z0-9_-]{1,400}$/.test(v);
const validPhoto = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const validRun = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9-]{36}$/.test(v);
const reply = (data: object, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
class JobError extends Error { constructor(message: string, readonly status: number) { super(message); } }
type Job = { kind: "publish" | "withdraw"; runId: string; cursor: string | null; processed: number; total: number; bytes: number; leaseId: string | null; leaseUntil: number };
function publicPrefix(albumId: string, runId: string) { return `gallery/published/${albumId}/${runId}/`; }
function config() {
  const { R2_PRIVATE_BUCKET: privateBucket, R2_PUBLIC_BUCKET: publicBucket, R2_ENDPOINT: endpoint, R2_ACCESS_KEY_ID: accessKeyId, R2_SECRET_ACCESS_KEY: secretAccessKey, R2_PUBLIC_BASE_URL: base } = process.env;
  if (!privateBucket || !publicBucket || privateBucket === publicBucket || !endpoint || !accessKeyId || !secretAccessKey || !base) throw new JobError("Configurazione R2 incompleta. Verifica anche R2_PUBLIC_BASE_URL.", 500);
  const url = new URL(base);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.pathname !== "/") throw new JobError("Indirizzo pubblico R2 non valido.", 500);
  return { privateBucket, publicBucket, endpoint, accessKeyId, secretAccessKey, base: url.origin };
}
async function all<T>(promises: Promise<T>[]): Promise<T[]> {
  const results = await Promise.allSettled(promises);
  const failure = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
  if (failure) throw failure.reason;
  return results.map(r => (r as PromiseFulfilledResult<T>).value);
}
export async function POST(request: NextRequest) {
  try { await requireAdminApi(request); } catch { return reply({ error: "Accesso amministratore richiesto." }, 403); }
  try {
    const { albumId, seasonId, competitionId, action } = await request.json();
    if (!validId(albumId) || !validId(seasonId) || !validId(competitionId) || !["publish", "withdraw", "step"].includes(action)) return reply({ error: "Dati non validi." }, 400);
    return await withPlayerWriteLease(adminDb, "gallery-publication", async () => {
      const cfg = config();
      const ref = adminDb.collection("galleryAlbums").doc(albumId);
      const seasonRef = adminDb.collection("seasons").doc(seasonId);
      if (action !== "step") {
        const newRun = randomUUID();
        const job = await adminDb.runTransaction(async tx => {
          const [album, season] = await Promise.all([tx.get(ref), tx.get(seasonRef)]);
          if (!album.exists || album.get("seasonId") !== seasonId || album.get("competitionId") !== competitionId || season.get("status") !== "active" || season.get("competitionId") !== competitionId) throw new JobError("Album o stagione non disponibili.", 404);
          const state = album.get("status");
          const previous = album.get("publicationJob") as Job | undefined;
          if (previous?.leaseUntil && previous.leaseUntil > Date.now()) throw new JobError("Operazione già in corso. Riprova dopo il completamento del gruppo corrente.", 409);
          let next: Job;
          if (action === "publish") {
            if (state !== "draft" || previous) throw new JobError("L’album non è in bozza.", 409);
            const cover = album.get("coverPhotoId");
            const count = album.get("photoCount");
            if (!validPhoto(cover) || !Number.isSafeInteger(count) || count < 1) throw new JobError("Carica le fotografie e scegli una copertina prima di pubblicare.", 409);
            if (!(await tx.get(ref.collection("photos").doc(cover))).exists) throw new JobError("Copertina non disponibile.", 409);
            next = {kind:"publish",runId:newRun,cursor:null,processed:0,total:count,bytes:0,leaseId:null,leaseUntil:0};
          } else {
            // A failed/partial publication can also be cancelled without touching the originals.
            const runId = state === "publishing" && previous?.kind === "publish" ? previous.runId : album.get("publicRunId");
            if (!["published", "publishing"].includes(state) || !validRun(runId)) throw new JobError("Nessuna pubblicazione da ritirare.", 409);
            next = {kind:"withdraw",runId,cursor:null,processed:0,total:Number(album.get("photoCount") ?? 0)*2,bytes:0,leaseId:null,leaseUntil:0};
          }
          tx.update(ref, {status:next.kind === "publish" ? "publishing" : "withdrawing", publicationJob:next, updatedAt:FieldValue.serverTimestamp()});
          return next;
        });
        return reply({done:false,job});
      }
      const leaseId = randomUUID();
      const job = await adminDb.runTransaction(async tx => {
        const [album, season] = await Promise.all([tx.get(ref), tx.get(seasonRef)]);
        if (!album.exists || album.get("seasonId") !== seasonId || album.get("competitionId") !== competitionId || season.get("competitionId") !== competitionId || season.get("status") !== "active") throw new JobError("Album o stagione non disponibili.",404);
        const current = album.get("publicationJob") as Job | undefined;
        if (!current || !validRun(current.runId) || album.get("status") !== (current.kind === "publish" ? "publishing" : "withdrawing")) throw new JobError("Nessuna operazione da completare.",409);
        if (current.leaseUntil > Date.now()) throw new JobError("Un altro caricamento del gruppo è in corso. Riprova tra poco.",409);
        tx.update(ref,{"publicationJob.leaseId":leaseId,"publicationJob.leaseUntil":Date.now()+LEASE_MS});
        return current;
      });
      const client = new S3Client({region:"auto", endpoint:cfg.endpoint, forcePathStyle:true, credentials:{accessKeyId:cfg.accessKeyId,secretAccessKey:cfg.secretAccessKey}, requestChecksumCalculation:"WHEN_REQUIRED", responseChecksumValidation:"WHEN_REQUIRED", maxAttempts:2});
      const signal = AbortSignal.timeout(28_000);
      const prefix = publicPrefix(albumId, job.runId);
      const next = {...job,leaseId:null,leaseUntil:0};
      let done = false;
      try {
        if (job.kind === "publish") {
          const base = ref.collection("photos").orderBy(FieldPath.documentId());
          const page = await (job.cursor ? base.startAfter(job.cursor) : base).limit(PAGE+1).get();
          const photos = page.docs.slice(0,PAGE);
          for (let i=0;i<photos.length;i+=3) {
            const group = photos.slice(i,i+3);
            const bytes = await all(group.flatMap(p => variants.map(async variant => {
              if (!validPhoto(p.id)) throw new Error("Identificativo fotografia non valido");
              const source = `gallery/staging/${albumId}/${p.id}/${variant}.webp`;
              const key = `${prefix}${p.id}/${variant}.webp`;
              const expected = p.get(`sizes.${variant}`);
              if (!Number.isSafeInteger(expected) || expected < 1) throw new Error("Dimensioni fotografia mancanti");
              await client.send(new CopyObjectCommand({Bucket:cfg.publicBucket,Key:key,CopySource:`/${cfg.privateBucket}/${source}`,MetadataDirective:"REPLACE",ContentType:"image/webp",CacheControl:"no-store"}),{abortSignal:signal});
              const head = await client.send(new HeadObjectCommand({Bucket:cfg.publicBucket,Key:key}),{abortSignal:signal});
              if (head.ContentLength !== expected || head.ContentType !== "image/webp") throw new Error("Copia non verificata");
              return expected as number;
            })));
            next.bytes += bytes.reduce((sum,n)=>sum+n,0);
          }
          next.processed += photos.length;
          if (photos.length) next.cursor = photos[photos.length-1].id;
          done = page.size <= PAGE;
          if (done && next.processed !== job.total) throw new JobError("Conteggio fotografie cambiato: ritira la pubblicazione parziale e riprova.",409);
        } else {
          const page = await client.send(new ListObjectsV2Command({Bucket:cfg.publicBucket,Prefix:prefix,MaxKeys:20}),{abortSignal:signal});
          const keys = (page.Contents ?? []).map(o=>o.Key).filter((k):k is string=>typeof k === "string" && k.startsWith(prefix));
          // Never delete any object outside the exact publication prefix.
          for (let i=0;i<keys.length;i+=5) await all(keys.slice(i,i+5).map(Key=>client.send(new DeleteObjectCommand({Bucket:cfg.publicBucket,Key}),{abortSignal:signal})));
          next.processed += keys.length;
          // Verify absence in a subsequent list call (also handles partial retries).
          done = keys.length===0 && !page.IsTruncated;
        }
        await adminDb.runTransaction(async tx => {
          const [album,season] = await Promise.all([tx.get(ref),tx.get(seasonRef)]);
          if (album.get("publicationJob.leaseId") !== leaseId || album.get("publicationJob.runId") !== job.runId || album.get("publicationJob.kind") !== job.kind) throw new JobError("Operazione modificata. Aggiorna l’album.",409);
          if (job.kind === "publish" && (season.get("status") !== "active" || season.get("competitionId") !== competitionId)) throw new JobError("Stagione non più attiva.",409);
          if (!done) tx.update(ref,{publicationJob:next,updatedAt:FieldValue.serverTimestamp()});
          else if (job.kind === "publish") tx.update(ref,{status:"published",publicRunId:job.runId,publicPrefix:prefix,publicStorageBytes:next.bytes,publishedAt:FieldValue.serverTimestamp(),publicationJob:FieldValue.delete(),updatedAt:FieldValue.serverTimestamp()});
          else tx.update(ref,{status:"draft",publicRunId:FieldValue.delete(),publicPrefix:FieldValue.delete(),publicStorageBytes:FieldValue.delete(),publishedAt:FieldValue.delete(),publicationJob:FieldValue.delete(),updatedAt:FieldValue.serverTimestamp()});
        });
        return reply({done,job:next});
      } catch (error) {
        // The cursor is committed only after an entire batch succeeds. Repeating a batch is safe.
        await adminDb.runTransaction(async tx=>{const a=await tx.get(ref);if(a.get("publicationJob.leaseId")===leaseId)tx.update(ref,{"publicationJob.leaseId":null,"publicationJob.leaseUntil":0});}).catch(()=>undefined);
        throw error;
      } finally { client.destroy(); }
    });
  } catch (error) {
    const maintenance = playerWriteMaintenanceResponse(error); if (maintenance) return maintenance;
    if (error instanceof JobError) return reply({error:error.message},error.status);
    console.error("Gallery publication",error instanceof Error?error.name:"Unknown");
    return reply({error:"Operazione non completata. Le fotografie private sono conservate. Usa Riprendi operazione."},500);
  }
}
