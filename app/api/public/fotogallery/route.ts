import { NextRequest } from "next/server";
import { FieldPath, type DocumentSnapshot } from "firebase-admin/firestore";
import { adminDb } from "@/src/lib/firebaseAdmin";
import { currentGallerySeasons, galleryLinks, galleryLinksForSeason, GALLERY_MATCH_SLUG, isFinalGalleryCompetition, isPublishedGalleryAlbum, isRegularGalleryCompetition, publishedAlbumsForSeason } from "@/src/lib/gallery/publicLinks";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const id = /^[a-zA-Z0-9_-]{1,400}$/;
const photo = /^[a-f0-9]{64}$/;
const reply = (data: object, status = 200) => Response.json(data, {status, headers: {"Cache-Control":"no-store"}});
export async function GET(req: NextRequest) {
  const q=req.nextUrl.searchParams;
  let seasonId=q.get("seasonId")??"", competitionId=q.get("competitionId")??"";
  const matchSlug=q.get("matchSlug")??"", albumId=q.get("albumId")??"", cursor=q.get("cursor")??"";
  if (!id.test(competitionId) || (albumId&&!id.test(albumId)) || (cursor&&!photo.test(cursor)) || (cursor&&!albumId) || (matchSlug&&(albumId||seasonId||cursor||matchSlug.length>400||!GALLERY_MATCH_SLUG.test(matchSlug)||(!isRegularGalleryCompetition(competitionId)&&!isFinalGalleryCompetition(competitionId)))) || (!matchSlug&&!id.test(seasonId))) return reply({error:"Dati non validi"},400);
  try {
    const base=new URL(process.env.R2_PUBLIC_BASE_URL??"");
    if(base.protocol!=="https:"||base.username||base.password||base.pathname!=="/"||base.search||base.hash) throw new Error("Invalid gallery base");
    const prefix=(d:DocumentSnapshot)=>`${base.origin}/gallery/published/${d.id}/${d.get("publicRunId")}/`;
    const mapped=(d:DocumentSnapshot,href?:string)=>({albumId:d.id,href,seasonId:String(d.get("seasonId")),competitionId:String(d.get("competitionId")),homeName:String(d.get("homeName")??""),awayName:String(d.get("awayName")??""),homeLogo:String(d.get("homeLogo")??""),awayLogo:String(d.get("awayLogo")??""),date:String(d.get("date")??""),time:String(d.get("time")??""),photoCount:Number(d.get("photoCount")??0),coverUrl:`${prefix(d)}${d.get("coverPhotoId")}/preview.webp`});
    let d:DocumentSnapshot|undefined, href:string|undefined;
    if(matchSlug) {
      const final=isFinalGalleryCompetition(competitionId);
      const seasons=await currentGallerySeasons(final?undefined:competitionId);
      if(!seasons.length||(!final&&seasons.length!==1)) return reply({error:"Stagione non disponibile"},404);
      const candidates=(await Promise.all(seasons.map(publishedAlbumsForSeason))).flat().filter(a=>a.get("phase")===(final?"final":"regular"));
      const links=await galleryLinks(candidates);
      href=`/fotogallery/${competitionId}/${matchSlug}`;
      const matches=candidates.filter(a=>links.get(a.id)===href);
      if(matches.length!==1) return reply({error:"Album non disponibile"},404);
      d=matches[0]; seasonId=String(d.get("seasonId")); competitionId=String(d.get("competitionId"));
    } else {
      // Pagination by albumId: one season, one album, one photo page, one publication recheck.
      // No season-wide album query, team reads, or slug computation on this path.
      const [season,album]=await Promise.all([adminDb.collection("seasons").doc(seasonId).get(),albumId?adminDb.collection("galleryAlbums").doc(albumId).get():Promise.resolve(undefined)]);
      if(season.get("status")!=="active"||season.get("competitionId")!==competitionId) return reply({error:"Stagione non disponibile"},404);
      if(!albumId) {
        const visible=await publishedAlbumsForSeason({id:seasonId,competitionId});
        const links=season.get("isCurrent")===true?await galleryLinksForSeason(visible,seasonId,competitionId):new Map<string,string>();
        return reply({albums:visible.map(a=>mapped(a,links.get(a.id))).sort((a,b)=>`${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`))});
      }
      d=album;
    }
    if(!d||!isPublishedGalleryAlbum(d,seasonId,competitionId)) return reply({error:"Album non disponibile"},404);
    const query=d.ref.collection("photos").orderBy(FieldPath.documentId());
    const page=await (cursor?query.startAfter(cursor):query).limit(25).get();
    const photos=page.docs.slice(0,24).filter(p=>photo.test(p.id)).map(p=>({id:p.id,thumb:`${prefix(d!)}${p.id}/thumb.webp`,preview:`${prefix(d!)}${p.id}/preview.webp`}));
    const current=await d.ref.get();
    if(!isPublishedGalleryAlbum(current,seasonId,competitionId)||current.get("publicRunId")!==d.get("publicRunId")) return reply({error:"Album non disponibile"},404);
    return reply({album:mapped(d,href),photos,next:page.size>24?page.docs[23].id:null});
  } catch { return reply({error:"Fotogallery temporaneamente non disponibile"},503); }
}
