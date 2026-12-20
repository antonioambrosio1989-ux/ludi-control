import "server-only";
import { withPlayerWriteLease } from "@/src/server/player/PlayerWriteCoordination";
import { playerWriteMaintenanceResponse } from "@/src/lib/playerWriteMaintenanceResponse";
import { buildGalleryMatchSlug, galleryLinksForSeason, galleryRouteCompetition } from "@/src/lib/gallery/publicLinks";
import { NextRequest } from "next/server";
import { FieldValue, type DocumentData } from "firebase-admin/firestore";
import { adminDb } from "@/src/lib/firebaseAdmin";
import { requireAdminApi } from "@/src/lib/requireAdminApi";
import { galleryAlbumId, galleryIdPattern, type GalleryMatch } from "@/src/lib/gallery/model";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const reply = (data: object, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
const valid = (v: unknown): v is string => typeof v === "string" && galleryIdPattern.test(v);
async function allowedSeason(seasonId: string, competitionId: string) {
  const season = await adminDb.collection("seasons").doc(seasonId).get();
  return season.exists && season.get("competitionId") === competitionId && season.get("status") === "active";
}
async function resolveMatch(id: string, phase: GalleryMatch["phase"], data: DocumentData, competitionId: string): Promise<GalleryMatch | null> {
  const homeTeamId = String(data.homeTeamId ?? "");
  const awayTeamId = String(data.awayTeamId ?? "");
  if (!valid(homeTeamId) || !valid(awayTeamId) || homeTeamId === awayTeamId) return null;
  const [home, away] = await adminDb.getAll(adminDb.collection("teams").doc(homeTeamId), adminDb.collection("teams").doc(awayTeamId));
  if (!home.exists || !away.exists) return null;
  const publicMatchSlug=buildGalleryMatchSlug({shortName:home.get("shortName"),name:home.get("name")},{shortName:away.get("shortName"),name:away.get("name")});
  const publicCompetitionSlug=galleryRouteCompetition(phase,competitionId,data.competition);
  return { ...(publicMatchSlug&&publicCompetitionSlug?{publicMatchSlug,publicCompetitionSlug}:{}), id, phase, date: String(data.date ?? ""), time: String(data.time ?? ""), homeTeamId, awayTeamId,
    homeName: String(home.get("name") ?? homeTeamId), awayName: String(away.get("name") ?? awayTeamId),
    homeLogo: String(home.get("logoUrl") ?? ""), awayLogo: String(away.get("logoUrl") ?? "") };
}
export async function GET(request: NextRequest) {
  try { await requireAdminApi(request); } catch { return reply({error:"Accesso amministratore richiesto."},403); }
  const seasonId = request.nextUrl.searchParams.get("seasonId");
  const competitionId = request.nextUrl.searchParams.get("competitionId");
  if (!valid(seasonId) || !valid(competitionId)) return reply({error:"Contesto non valido."},400);
  try {
    if (!await allowedSeason(seasonId,competitionId)) return reply({error:"Stagione attiva non valida."},409);
    const [regular, final, albums] = await Promise.all([
      adminDb.collection("matches").where("seasonId","==",seasonId).get(),
      adminDb.collection("finalStageMatches").where("seasonId","==",seasonId).get(),
      adminDb.collection("galleryAlbums").where("seasonId","==",seasonId).get()
    ]);
    const candidates = [...regular.docs.map(doc=>({doc,phase:"regular" as const})), ...final.docs.map(doc=>({doc,phase:"final" as const}))].filter(({doc})=>doc.get("published") === true && !["cancelled","walkover"].includes(String(doc.get("status"))));
    const matches: GalleryMatch[] = [];
    for (let i=0;i<candidates.length;i+=20) {
      const batch = await Promise.all(candidates.slice(i,i+20).map(({doc,phase})=>resolveMatch(doc.id,phase,doc.data(),competitionId)));
      matches.push(...batch.filter((m): m is GalleryMatch => m !== null));
    }
    matches.sort((a,b)=>`${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`));
    const currentSeason=await adminDb.collection("seasons").doc(seasonId).get();
    const links = currentSeason.get("isCurrent")===true ? await galleryLinksForSeason(albums.docs,seasonId,competitionId) : new Map<string,string>();
    return reply({matches, albums: albums.docs.filter(d=>d.get("competitionId")===competitionId).map(d=>{
      const prefix=d.get("publicPrefix"), cover=d.get("coverPhotoId"), base=process.env.R2_PUBLIC_BASE_URL;
      let publicCoverUrl: string | null = null;
      if (d.get("status")==="published" && typeof prefix==="string" && prefix.startsWith(`gallery/published/${d.id}/`) && typeof cover==="string" && /^[a-f0-9]{64}$/.test(cover) && base) {
        try { const url=new URL(base); if(url.protocol==="https:") publicCoverUrl=`${url.origin}/${prefix}${cover}/preview.webp`; } catch { /* Invalid public URL; keep the album manageable. */ }
      }
      return {...d.data(),albumId:d.id,publicCoverUrl,href:links.get(d.id)};
    })});
  } catch (error) { console.error("Gallery list",error); return reply({error:"Impossibile caricare la Fotogallery."},500); }
}
export async function POST(request: NextRequest) {
  try { await requireAdminApi(request); } catch { return reply({error:"Accesso amministratore richiesto."},403); }
  try {
    const body = await request.json();
    const {seasonId,competitionId,matchId,phase} = body ?? {};
    if (!valid(seasonId)||!valid(competitionId)||!valid(matchId)||(phase!=="regular"&&phase!=="final")) return reply({error:"Dati non validi."},400);
    return await withPlayerWriteLease(adminDb, "gallery-draft", async () => {
      if (!await allowedSeason(seasonId,competitionId)) return reply({error:"Stagione attiva non valida."},409);
      const match = await adminDb.collection(phase==="regular"?"matches":"finalStageMatches").doc(matchId).get();
      if (!match.exists || match.get("seasonId")!==seasonId || match.get("published")!==true || ["cancelled","walkover"].includes(String(match.get("status")))) return reply({error:"Partita non disponibile."},404);
      const metadata = await resolveMatch(match.id,phase,match.data()!,competitionId);
      if (!metadata) return reply({error:"Squadre non disponibili."},409);
      const albumId = galleryAlbumId(seasonId,phase,matchId);
      const ref = adminDb.collection("galleryAlbums").doc(albumId);
      await adminDb.runTransaction(async tx=>{
        const [existing, season, currentMatch, retired] = await Promise.all([tx.get(ref),tx.get(adminDb.collection("seasons").doc(seasonId)),tx.get(match.ref),tx.get(adminDb.collection("galleryMaintenanceTombstones").doc(albumId))]);
        if (retired.exists) throw new Error("Album scaduto definitivamente");
        if (season.get("status")!=="active" || season.get("competitionId")!==competitionId || currentMatch.get("seasonId")!==seasonId || currentMatch.get("published")!==true || ["cancelled","walkover"].includes(String(currentMatch.get("status"))) || String(currentMatch.get("homeTeamId"))!==metadata.homeTeamId || String(currentMatch.get("awayTeamId"))!==metadata.awayTeamId || (phase==="final" && currentMatch.get("competition")!==match.get("competition"))) throw new Error("Contesto cambiato");
        if (!existing.exists) tx.create(ref,{...metadata, matchId, competitionId,seasonId,status:"draft",photoCount:0,coverPhotoId:null,createdAt:FieldValue.serverTimestamp(),updatedAt:FieldValue.serverTimestamp()});
      });
      return reply({albumId});
    });
  } catch(error) { const maintenance = playerWriteMaintenanceResponse(error); if (maintenance) return maintenance;  console.error("Gallery draft",error); return reply({error:"Impossibile creare la bozza."},500); }
}
