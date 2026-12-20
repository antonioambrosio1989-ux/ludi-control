import "server-only";
import { withPlayerWriteLease } from "@/src/server/player/PlayerWriteCoordination";
import { playerWriteMaintenanceResponse } from "@/src/lib/playerWriteMaintenanceResponse";
import { NextRequest } from "next/server";
import { S3Client, PutObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/src/lib/firebaseAdmin";
import { requireAdminApi } from "@/src/lib/requireAdminApi";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const variants = ["thumb", "preview", "hd"] as const;
const types = {thumb:"image/webp",preview:"image/webp",hd:"image/jpeg"};
const reply = (data:object,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
export async function POST(request:NextRequest) {
  try { await requireAdminApi(request); } catch { return reply({error:"Accesso amministratore richiesto."},403); }
  try {
    const {albumId,seasonId,competitionId,photoId,action,sizes} = await request.json();
    if (typeof albumId!=="string"||!/^[a-zA-Z0-9_-]{1,400}$/.test(albumId)||typeof photoId!=="string"||!/^[a-f0-9]{64}$/.test(photoId)||!["prepare","finish"].includes(action)) return reply({error:"Dati non validi."},400);
    return await withPlayerWriteLease(adminDb, "gallery-upload", async () => {
      const ref=adminDb.collection("galleryAlbums").doc(albumId);
      const album=await ref.get();
      if (!album.exists||album.get("seasonId")!==seasonId||album.get("competitionId")!==competitionId||album.get("status")!=="draft") return reply({error:"Album in bozza non disponibile."},409);
      const season=await adminDb.collection("seasons").doc(album.get("seasonId")).get();
      if(season.get("status")!=="active"||season.get("competitionId")!==competitionId) return reply({error:"Stagione non attiva."},409);
      const photo=ref.collection("photos").doc(photoId);
      if((await photo.get()).exists) return reply({duplicate:true});
      const Bucket=process.env.R2_PRIVATE_BUCKET;
      if(!Bucket||!process.env.R2_ENDPOINT||!process.env.R2_ACCESS_KEY_ID||!process.env.R2_SECRET_ACCESS_KEY) return reply({error:"Configurazione R2 mancante."},500);
      const client=new S3Client({region:"auto",endpoint:process.env.R2_ENDPOINT,forcePathStyle:true,credentials:{accessKeyId:process.env.R2_ACCESS_KEY_ID,secretAccessKey:process.env.R2_SECRET_ACCESS_KEY},requestChecksumCalculation:"WHEN_REQUIRED"});
      const keys=Object.fromEntries(variants.map(v=>[v,`gallery/staging/${albumId}/${photoId}/${v}.${v==="hd"?"jpg":"webp"}`]));
      try {
        if(action==="prepare") {
          if(!sizes||variants.some(v=>!Number.isInteger(sizes[v])||sizes[v]<1||sizes[v]>10_000_000)) return reply({error:"Dimensione file non valida."},400);
          // Reserve the lifetime of issued PUT URLs before signing them.
          const allowed=await adminDb.runTransaction(async tx=>{
            const [a,p,s]=await Promise.all([tx.get(ref),tx.get(photo),tx.get(season.ref)]);
            if(!a.exists||a.get("status")!=="draft"||a.get("seasonId")!==seasonId||a.get("competitionId")!==competitionId||s.get("status")!=="active"||s.get("competitionId")!==competitionId)return false;
            if(p.exists)return "duplicate" as const;
            tx.update(ref,{uploadUntil:Math.max(Number(a.get("uploadUntil")??0),Date.now()+11*60_000)});return true;
          });
          if(allowed==="duplicate")return reply({duplicate:true});
          if(!allowed)return reply({error:"Album non disponibile per il caricamento."},409);
          const urls=Object.fromEntries(await Promise.all(variants.map(async v=>[v,await getSignedUrl(client,new PutObjectCommand({Bucket,Key:keys[v],ContentType:types[v],ContentLength:sizes[v],IfNoneMatch:"*"}),{expiresIn:600,signableHeaders:new Set(["content-type","content-length","if-none-match"])})])));
          return reply({urls});
        }
        const verified=await Promise.all(variants.map(async v=>{const h=await client.send(new HeadObjectCommand({Bucket,Key:keys[v]}));if(h.ContentType!==types[v]||!h.ContentLength||h.ContentLength>10_000_000)throw new Error("Oggetto non valido");return [v,h.ContentLength] as const;}));
        const bytes=verified.reduce((sum,[,n])=>sum+n,0);
        const duplicate=await adminDb.runTransaction(async tx=>{const [a,p,s]=await Promise.all([tx.get(ref),tx.get(photo),tx.get(season.ref)]);if(a.get("status")!=="draft"||s.get("status")!=="active"||s.get("competitionId")!==competitionId)throw new Error("Contesto cambiato");if(p.exists)return true;tx.create(photo,{photoId,keys,sizes:Object.fromEntries(verified),bytes,createdAt:FieldValue.serverTimestamp()});tx.update(ref,{photoCount:FieldValue.increment(1),storageBytes:FieldValue.increment(bytes),updatedAt:FieldValue.serverTimestamp()});return false;});
        return reply({duplicate,bytes});
      } finally {client.destroy();}
    });
  } catch(error){ const maintenance = playerWriteMaintenanceResponse(error); if (maintenance) return maintenance; console.error("Gallery upload",error instanceof Error?error.name:"Unknown");return reply({error:"Caricamento non completato. Riprova."},500);}
}
