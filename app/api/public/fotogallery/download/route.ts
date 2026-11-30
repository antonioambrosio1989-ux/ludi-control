import "server-only";
import { NextRequest } from "next/server";
import { S3Client, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { adminAuth, adminDb } from "@/src/lib/firebaseAdmin";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const reply = (data: object,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
const id=(v:unknown):v is string=>typeof v==="string"&&/^[a-zA-Z0-9_-]{1,400}$/.test(v);
export async function POST(req:NextRequest){
 const header=req.headers.get("authorization")??"";
 if(!header.startsWith("Bearer "))return reply({error:"Accedi per scaricare la fotografia."},401);
 try{await adminAuth.verifyIdToken(header.slice(7),true);}catch{return reply({error:"Sessione non valida. Accedi nuovamente."},401);}
 try{
 const {seasonId,competitionId,albumId,photoId}=await req.json();
 if(!id(seasonId)||!id(competitionId)||!id(albumId)||typeof photoId!=="string"||!/^[a-f0-9]{64}$/.test(photoId))return reply({error:"Dati non validi."},400);
 const ref=adminDb.collection("galleryAlbums").doc(albumId);
 const [album,season,photo]=await Promise.all([ref.get(),adminDb.collection("seasons").doc(seasonId).get(),ref.collection("photos").doc(photoId).get()]);
 if(!album.exists||!photo.exists||album.get("status")!=="published"||album.get("seasonId")!==seasonId||album.get("competitionId")!==competitionId||season.get("status")!=="active"||season.get("competitionId")!==competitionId)return reply({error:"Fotografia non disponibile."},404);
 const Bucket=process.env.R2_PRIVATE_BUCKET,endpoint=process.env.R2_ENDPOINT,accessKeyId=process.env.R2_ACCESS_KEY_ID,secretAccessKey=process.env.R2_SECRET_ACCESS_KEY;
 if(!Bucket||!endpoint||!accessKeyId||!secretAccessKey)return reply({error:"Download non configurato."},503);
 const client=new S3Client({region:"auto",endpoint,forcePathStyle:true,credentials:{accessKeyId,secretAccessKey}});
 try{const url=await getSignedUrl(client,new GetObjectCommand({Bucket,Key:`gallery/staging/${albumId}/${photoId}/hd.jpg`,ResponseContentDisposition:`attachment; filename="Ludi-${photoId.slice(0,12)}.jpg"`,ResponseContentType:"image/jpeg",ResponseCacheControl:"private, no-store"}),{expiresIn:60});
 const current=await ref.get();if(current.get("status")!=="published"||current.get("publicRunId")!==album.get("publicRunId"))return reply({error:"Album non disponibile."},404);
 return reply({url});}finally{client.destroy();}
 }catch{return reply({error:"Download temporaneamente non disponibile."},503);}
}
