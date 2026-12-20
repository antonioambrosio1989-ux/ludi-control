import "server-only";
import { withPlayerWriteLease } from "@/src/server/player/PlayerWriteCoordination";
import { playerWriteMaintenanceResponse } from "@/src/lib/playerWriteMaintenanceResponse";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { S3Client, DeleteObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { FieldValue, FieldPath } from "firebase-admin/firestore";
import { adminDb } from "@/src/lib/firebaseAdmin";
import { requireAdminApi } from "@/src/lib/requireAdminApi";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=45;
const id=(v:unknown):v is string=>typeof v==="string"&&/^[a-zA-Z0-9_-]{1,400}$/.test(v);
const pid=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
const reply=(data:object,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
class JobError extends Error {constructor(message:string,readonly status:number,readonly retryAt?:number){super(message);}}
type Job={kind:"photos"|"album";ids:string[];processed:number;total:number;leaseId:string|null;leaseUntil:number};
function configuration(){
 const {R2_PRIVATE_BUCKET:privateBucket,R2_PUBLIC_BUCKET:publicBucket,R2_ENDPOINT:endpoint,R2_ACCESS_KEY_ID:accessKeyId,R2_SECRET_ACCESS_KEY:secretAccessKey}=process.env;
 if(!privateBucket||!publicBucket||privateBucket===publicBucket||!endpoint||!accessKeyId||!secretAccessKey)throw new JobError("Configurazione R2 incompleta.",500);
 return {privateBucket,publicBucket,endpoint,accessKeyId,secretAccessKey};
}
export async function POST(request:NextRequest){
 try{await requireAdminApi(request);}catch{return reply({error:"Accesso amministratore richiesto."},403);}
 try{
  const {albumId,seasonId,competitionId,action,photoIds}=await request.json();
  if(!id(albumId)||!id(seasonId)||!id(competitionId)||!["photos","album","step"].includes(action))return reply({error:"Dati non validi."},400);
  return await withPlayerWriteLease(adminDb, "gallery-deletion", async () => {
    const cfg=configuration(),ref=adminDb.collection("galleryAlbums").doc(albumId),seasonRef=adminDb.collection("seasons").doc(seasonId);
    if(action!=="step"){
     if(action==="photos"&&(!Array.isArray(photoIds)||photoIds.length===0||photoIds.length>200||!photoIds.every(pid)))return reply({error:"Seleziona da 1 a 200 fotografie per operazione."},400);
     const ids:string[]=action==="photos"?[...new Set<string>(photoIds)]:[];
     const job=await adminDb.runTransaction(async tx=>{
      const [a,s]=await Promise.all([tx.get(ref),tx.get(seasonRef)]);
      if(!a.exists||a.get("seasonId")!==seasonId||a.get("competitionId")!==competitionId||s.get("competitionId")!==competitionId||s.get("status")!=="active")throw new JobError("Album o stagione non disponibili.",404);
      if(a.get("status")!=="draft"||a.get("publicationJob")||a.get("deletionJob")||a.get("publicPrefix")||a.get("publicRunId"))throw new JobError("Ritira completamente l’album prima di eliminare.",409);
      const uploadUntil=Number(a.get("uploadUntil")??0);
      if(uploadUntil>Date.now())throw new JobError("Attendi la scadenza degli URL di caricamento.",409,uploadUntil);
      if(ids.length){const docs=await Promise.all(ids.map(p=>tx.get(ref.collection("photos").doc(p))));if(docs.some(d=>!d.exists))throw new JobError("Selezione cambiata: aggiorna le fotografie.",409);}
      const j:Job={kind:action,ids,processed:0,total:action==="album"?Number(a.get("photoCount")??0):ids.length,leaseId:null,leaseUntil:0};
      tx.update(ref,{status:"deleting",deletionJob:j,updatedAt:FieldValue.serverTimestamp()});return j;
     });return reply({done:false,job});
    }
    const leaseId=randomUUID();
    const job=await adminDb.runTransaction(async tx=>{
     const [a,s]=await Promise.all([tx.get(ref),tx.get(seasonRef)]);
     if(!a.exists||a.get("seasonId")!==seasonId||a.get("competitionId")!==competitionId||s.get("competitionId")!==competitionId||s.get("status")!=="active"||a.get("status")!=="deleting")throw new JobError("Nessuna cancellazione disponibile.",409);
     const j=a.get("deletionJob") as Job|undefined;
     if(!j||!["photos","album"].includes(j.kind))throw new JobError("Operazione non valida.",409);
     if(j.leaseUntil>Date.now())throw new JobError("Gruppo già in corso; riprova dopo la scadenza del blocco.",409);
     const next={...j,leaseId,leaseUntil:Date.now()+120_000};tx.update(ref,{deletionJob:next});return next;
    });
    const client=new S3Client({region:"auto",endpoint:cfg.endpoint,forcePathStyle:true,credentials:{accessKeyId:cfg.accessKeyId,secretAccessKey:cfg.secretAccessKey}});
    try{
     const docs=job.kind==="album"?(await ref.collection("photos").orderBy(FieldPath.documentId()).limit(5).get()).docs:await Promise.all(job.ids.slice(job.processed,job.processed+5).map(p=>ref.collection("photos").doc(p).get()));
     if(docs.some(d=>!d.exists||!pid(d.id)||!Number.isSafeInteger(d.get("bytes"))||d.get("bytes")<0))throw new Error("Metadati non validi");
     for(const d of docs){for(const name of ["thumb.webp","preview.webp","hd.jpg"]){await client.send(new DeleteObjectCommand({Bucket:cfg.privateBucket,Key:`gallery/staging/${albumId}/${d.id}/${name}`}));}}
     if(job.kind==="album"&&!docs.length){
      // Remove leftovers under this exact album prefix only; repeat until empty.
      for(const [Bucket,Prefix] of [[cfg.privateBucket,`gallery/staging/${albumId}/`],[cfg.publicBucket,`gallery/published/${albumId}/`]]){
       const page=await client.send(new ListObjectsV2Command({Bucket,Prefix,MaxKeys:20}));
       const keys=(page.Contents??[]).map(o=>o.Key).filter((k):k is string=>typeof k==="string"&&k.startsWith(Prefix));
       if(keys.length){for(const Key of keys)await client.send(new DeleteObjectCommand({Bucket,Key}));await adminDb.runTransaction(async tx=>{const a=await tx.get(ref);if(a.get("deletionJob.leaseId")!==leaseId)throw new Error("Lease changed");tx.update(ref,{deletionJob:{...job,leaseId:null,leaseUntil:0}});});return reply({done:false,job});}
      }
     }
     const result=await adminDb.runTransaction(async tx=>{
      const a=await tx.get(ref);if(a.get("deletionJob.leaseId")!==leaseId||a.get("status")!=="deleting")throw new Error("Lease changed");
      const remaining=job.kind==="album"&&!docs.length?await tx.get(ref.collection("photos").limit(1)):null;
      if(remaining&&!remaining.empty)throw new Error("Album cambiato");
      const processed=job.processed+docs.length,next={...job,processed,leaseId:null,leaseUntil:0};
      if(job.kind==="album"&&!docs.length){tx.delete(ref);return {done:true,job:next};}
      const done=job.kind==="photos"&&processed===job.total;
      const bytes=docs.reduce((sum,d)=>sum+Number(d.get("bytes")),0);
      for(const d of docs)tx.delete(d.ref);
      tx.update(ref,{photoCount:Math.max(0,Number(a.get("photoCount")??0)-docs.length),storageBytes:Math.max(0,Number(a.get("storageBytes")??0)-bytes),coverPhotoId:docs.some(d=>d.id===a.get("coverPhotoId"))?null:a.get("coverPhotoId")??null,status:done?"draft":"deleting",deletionJob:done?FieldValue.delete():next,updatedAt:FieldValue.serverTimestamp()});
      return {done,job:next};
     });return reply(result);
    }catch(error){
     await adminDb.runTransaction(async tx=>{const a=await tx.get(ref);if(a.get("deletionJob.leaseId")===leaseId)tx.update(ref,{"deletionJob.leaseId":null,"deletionJob.leaseUntil":0});});throw error;
    }finally{client.destroy();}
  });
 }catch(error){const maintenance = playerWriteMaintenanceResponse(error); if (maintenance) return maintenance;
    if(error instanceof JobError)return reply({error:error.message,retryAt:error.retryAt,serverNow:Date.now()},error.status);console.error("Gallery deletion",error instanceof Error?error.name:"Unknown");return reply({error:"Cancellazione interrotta. Riprendi l’operazione senza ricreare l’album."},500);}
}
