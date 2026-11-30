import { NextRequest } from "next/server";
import { FieldPath } from "firebase-admin/firestore";
import { adminDb } from "@/src/lib/firebaseAdmin";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const id = /^[a-zA-Z0-9_-]{1,400}$/;
const photo = /^[a-f0-9]{64}$/;
const reply = (data: object, status = 200) => Response.json(data, {status, headers: {"Cache-Control":"no-store"}});
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const seasonId = q.get("seasonId") ?? "", competitionId = q.get("competitionId") ?? "", albumId = q.get("albumId") ?? "", cursor = q.get("cursor") ?? "";
  if (!id.test(seasonId) || !id.test(competitionId) || (albumId && !id.test(albumId)) || (cursor && !photo.test(cursor))) return reply({error:"Dati non validi"},400);
  try {
    const base = new URL(process.env.R2_PUBLIC_BASE_URL ?? "");
    if(base.protocol !== "https:" || base.username || base.password || base.pathname !== "/" || base.search || base.hash) throw new Error("Invalid gallery base");
    const season = await adminDb.collection("seasons").doc(seasonId).get();
    if(season.get("status") !== "active" || season.get("competitionId") !== competitionId) return reply({error:"Stagione non disponibile"},404);
    const albums = adminDb.collection("galleryAlbums");
    const docs = albumId ? [await albums.doc(albumId).get()] : (await albums.where("seasonId","==",seasonId).get()).docs;
    const visible = docs.filter(d=>d.exists && d.get("status")==="published" && d.get("seasonId")===seasonId && d.get("competitionId")===competitionId && id.test(d.id) && /^[a-f0-9-]{36}$/.test(String(d.get("publicRunId"))) && photo.test(String(d.get("coverPhotoId"))));
    const prefix = (d: typeof docs[number]) => `${base.origin}/gallery/published/${d.id}/${d.get("publicRunId")}/`;
    const mapped = visible.map(d=>({albumId:d.id,homeName:String(d.get("homeName")??""),awayName:String(d.get("awayName")??""),homeLogo:String(d.get("homeLogo")??""),awayLogo:String(d.get("awayLogo")??""),date:String(d.get("date")??""),time:String(d.get("time")??""),photoCount:Number(d.get("photoCount")??0),coverUrl:`${prefix(d)}${d.get("coverPhotoId")}/preview.webp`}));
    if(!albumId) return reply({albums:mapped.sort((a,b)=>`${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`))});
    const d = visible[0]; if(!d) return reply({error:"Album non disponibile"},404);
    const query = d.ref.collection("photos").orderBy(FieldPath.documentId());
    const page = await (cursor?query.startAfter(cursor):query).limit(31).get();
    const photos = page.docs.slice(0,30).filter(p=>photo.test(p.id)).map(p=>({id:p.id,thumb:`${prefix(d)}${p.id}/thumb.webp`,preview:`${prefix(d)}${p.id}/preview.webp`}));
    const current = await d.ref.get();
    if(current.get("status")!=="published" || current.get("publicRunId")!==d.get("publicRunId")) return reply({error:"Album non disponibile"},404);
    return reply({album:mapped[0],photos,next:page.size>30?page.docs[29].id:null});
  } catch { return reply({error:"Fotogallery temporaneamente non disponibile"},503); }
}
