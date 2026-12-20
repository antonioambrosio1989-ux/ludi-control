import "server-only";
import { withPlayerWriteLease } from "@/src/server/player/PlayerWriteCoordination";
import { playerWriteMaintenanceResponse } from "@/src/lib/playerWriteMaintenanceResponse";
import { NextRequest } from "next/server";
import { S3Client, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { FieldPath, FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/src/lib/firebaseAdmin";
import { requireAdminApi } from "@/src/lib/requireAdminApi";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const reply = (data: object, status = 200) => Response.json(data, {status, headers:{"Cache-Control":"no-store"}});
const id = (v: unknown): v is string => typeof v === "string" && /^[a-zA-Z0-9_-]{1,400}$/.test(v);
const photoIdValid = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
async function authorized(request: NextRequest) { try { await requireAdminApi(request); return true; } catch { return false; } }
export async function GET(request: NextRequest) {
  if (!await authorized(request)) return reply({error:"Accesso amministratore richiesto."},403);
  const q = request.nextUrl.searchParams;
  const albumId=q.get("albumId"), seasonId=q.get("seasonId"), competitionId=q.get("competitionId"), cursor=q.get("cursor");
  if (!id(albumId)||!id(seasonId)||!id(competitionId)||(cursor!==null&&!photoIdValid(cursor))) return reply({error:"Contesto non valido."},400);
  try {
    const ref=adminDb.collection("galleryAlbums").doc(albumId);
    const [album,season]=await Promise.all([ref.get(),adminDb.collection("seasons").doc(seasonId).get()]);
    if (!album.exists||album.get("seasonId")!==seasonId||album.get("competitionId")!==competitionId||season.get("status")!=="active"||season.get("competitionId")!==competitionId) return reply({error:"Album non disponibile."},404);
    const Bucket=process.env.R2_PRIVATE_BUCKET;
    if (!Bucket||!process.env.R2_ENDPOINT||!process.env.R2_ACCESS_KEY_ID||!process.env.R2_SECRET_ACCESS_KEY) return reply({error:"Configurazione R2 mancante."},500);
    const client=new S3Client({region:"auto",endpoint:process.env.R2_ENDPOINT,forcePathStyle:true,credentials:{accessKeyId:process.env.R2_ACCESS_KEY_ID,secretAccessKey:process.env.R2_SECRET_ACCESS_KEY}});
    try {
      const base=ref.collection("photos").orderBy(FieldPath.documentId());
      const page=await (cursor?base.startAfter(cursor):base).limit(31).get();
      const sign=async (pid:string,variant:"thumb"|"preview")=>getSignedUrl(client,new GetObjectCommand({Bucket,Key:`gallery/staging/${albumId}/${pid}/${variant}.webp`}),{expiresIn:900});
      const photos=await Promise.all(page.docs.slice(0,30).map(async p=>({photoId:p.id,thumbUrl:await sign(p.id,"thumb"),previewUrl:await sign(p.id,"preview")})));
      const coverPhotoId=album.get("coverPhotoId");
      const coverUrl=photoIdValid(coverPhotoId)&&(await ref.collection("photos").doc(coverPhotoId).get()).exists?await sign(coverPhotoId,"preview"):null;
      return reply({photos,coverPhotoId:coverPhotoId??null,coverUrl,nextCursor:page.size>30?photos[29].photoId:null});
    } finally {client.destroy();}
  } catch {return reply({error:"Impossibile leggere le fotografie."},500);}
}
export async function POST(request: NextRequest) {
  if (!await authorized(request)) return reply({error:"Accesso amministratore richiesto."},403);
  try {
    const {albumId,seasonId,competitionId,photoId}=await request.json();
    if(!id(albumId)||!id(seasonId)||!id(competitionId)||!photoIdValid(photoId))return reply({error:"Dati non validi."},400);
    return await withPlayerWriteLease(adminDb, "gallery-cover", async () => {
      const ref=adminDb.collection("galleryAlbums").doc(albumId);
      const saved=await adminDb.runTransaction(async tx=>{
        const [a,s,p]=await Promise.all([tx.get(ref),tx.get(adminDb.collection("seasons").doc(seasonId)),tx.get(ref.collection("photos").doc(photoId))]);
        if(!a.exists||!p.exists||a.get("status")!=="draft"||a.get("seasonId")!==seasonId||a.get("competitionId")!==competitionId||s.get("status")!=="active"||s.get("competitionId")!==competitionId)return false;
        tx.update(ref,{coverPhotoId:photoId,updatedAt:FieldValue.serverTimestamp()});return true;
      });
      return saved?reply({ok:true}):reply({error:"Album o fotografia non disponibili."},409);
    });
  } catch (error) {return playerWriteMaintenanceResponse(error) ?? reply({error:"Impossibile salvare la copertina."},500);}
}
