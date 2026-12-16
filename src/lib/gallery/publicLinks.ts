import "server-only";
import { adminDb } from "@/src/lib/firebaseAdmin";
import type { DocumentSnapshot } from "firebase-admin/firestore";

export const REGULAR_GALLERY_COMPETITIONS = ["premier-league", "championship", "league-one"] as const;
const FINAL_GALLERY_COMPETITIONS = {
  championsLeague: "champions-league",
  europaLeague: "europa-league",
  conferenceLeague: "conference-league",
  ludiFootballLeagueCup: "ludi-football-league-cup",
} as const;
export const GALLERY_MATCH_SLUG = /^[a-z0-9]+-[a-z0-9]+$/;
const validId = /^[a-zA-Z0-9_-]{1,400}$/;
const photo = /^[a-f0-9]{64}$/;
export function isRegularGalleryCompetition(value: string) {
  return (REGULAR_GALLERY_COMPETITIONS as readonly string[]).includes(value);
}
export function isFinalGalleryCompetition(value: string) {
  return (Object.values(FINAL_GALLERY_COMPETITIONS) as string[]).includes(value);
}
export function galleryRouteCompetition(phase: unknown, competitionId: string, finalCompetition?: unknown): string | undefined {
  if (!isRegularGalleryCompetition(competitionId)) return undefined;
  if (phase === "regular") return competitionId;
  if (phase === "final" && typeof finalCompetition === "string" && Object.prototype.hasOwnProperty.call(FINAL_GALLERY_COMPETITIONS, finalCompetition)) {
    return FINAL_GALLERY_COMPETITIONS[finalCompetition as keyof typeof FINAL_GALLERY_COMPETITIONS];
  }
  return undefined;
}
// Identical normalization to Ludi OS buildMatchSlug; the order is home-away.
function code(value: unknown): string {
  return (typeof value === "string" ? value : "").trim().normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("it-IT").replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "");
}
export function buildGalleryMatchSlug(home: {shortName?: unknown; name?: unknown}, away: {shortName?: unknown; name?: unknown}): string | undefined {
  const slug = `${code(home.shortName || home.name)}-${code(away.shortName || away.name)}`;
  return slug.length <= 400 && GALLERY_MATCH_SLUG.test(slug) ? slug : undefined;
}
export function isPublishedGalleryAlbum(d: DocumentSnapshot, seasonId: string, competitionId: string) {
  return d.exists && d.get("status") === "published" && d.get("seasonId") === seasonId && d.get("competitionId") === competitionId && validId.test(d.id) && /^[a-f0-9-]{36}$/.test(String(d.get("publicRunId"))) && photo.test(String(d.get("coverPhotoId")));
}
export function uniqueGalleryPaths(entries: {id:string; path:string}[]): Map<string,string> {
  const counts = new Map<string, number>();
  for (const e of entries) counts.set(e.path, (counts.get(e.path) ?? 0) + 1);
  return new Map(entries.filter(e => counts.get(e.path) === 1).map(e => [e.id, e.path]));
}
async function readAll(collection: "teams" | "finalStageMatches", ids: string[]) {
  const unique = [...new Set(ids)].filter(id => validId.test(id));
  const result = new Map<string, DocumentSnapshot>();
  for (let i=0; i<unique.length; i+=100) {
    const docs = await adminDb.getAll(...unique.slice(i,i+100).map(id => adminDb.collection(collection).doc(id)));
    for (const d of docs) if (d.exists) result.set(d.id,d);
  }
  return result;
}
// New albums have a slug snapshot from creation. Older albums use the same team codes as match pages.
// This helper never writes to Firestore and never creates hash suffixes.
export async function galleryLinks(docs: DocumentSnapshot[]): Promise<Map<string,string>> {
  const published = docs.filter(d => isPublishedGalleryAlbum(d,String(d.get("seasonId")??""),String(d.get("competitionId")??"")));
  const legacy = published.filter(d => !d.get("publicMatchSlug") || !d.get("publicCompetitionSlug"));
  const [teams, finals] = await Promise.all([
    readAll("teams",legacy.flatMap(d=>[String(d.get("homeTeamId")??""),String(d.get("awayTeamId")??"")])),
    readAll("finalStageMatches",legacy.filter(d=>d.get("phase")==="final").map(d=>String(d.get("matchId")??""))),
  ]);
  const entries: {id:string;path:string}[] = [];
  for (const d of published) {
    const phase=d.get("phase"), competitionId=String(d.get("competitionId")??"");
    const storedSlug=d.get("publicMatchSlug"), storedCompetition=d.get("publicCompetitionSlug");
    let slug: string | undefined, route: string | undefined;
    if (storedSlug || storedCompetition) {
      if (typeof storedSlug !== "string" || storedSlug.length>400 || !GALLERY_MATCH_SLUG.test(storedSlug) || typeof storedCompetition !== "string") continue;
      if (!isRegularGalleryCompetition(competitionId) || (phase==="regular" ? storedCompetition!==competitionId : phase!=="final" || !isFinalGalleryCompetition(storedCompetition))) continue;
      slug=storedSlug; route=storedCompetition;
    } else {
      const home=teams.get(String(d.get("homeTeamId")??"")), away=teams.get(String(d.get("awayTeamId")??""));
      if (!home || !away) continue;
      const match=finals.get(String(d.get("matchId")??""));
      if (phase==="final" && (!match || match.get("seasonId")!==d.get("seasonId") || String(match.get("homeTeamId"))!==String(d.get("homeTeamId")) || String(match.get("awayTeamId"))!==String(d.get("awayTeamId")))) continue;
      route=galleryRouteCompetition(phase,competitionId,match?.get("competition"));
      slug=buildGalleryMatchSlug({shortName:home.get("shortName"),name:home.get("name")},{shortName:away.get("shortName"),name:away.get("name")});
    }
    if (route && slug) entries.push({id:d.id,path:`/fotogallery/${route}/${slug}`});
  }
  return uniqueGalleryPaths(entries);
}
export type GallerySeason = {id:string;competitionId:string};
// Finals may belong to any of the three active leagues; never guess from the UI selection.
export async function currentGallerySeasons(competitionId?: string): Promise<GallerySeason[]> {
  const q = competitionId ? adminDb.collection("seasons").where("competitionId","==",competitionId) : adminDb.collection("seasons").where("isCurrent","==",true);
  const docs=(await q.get()).docs;
  const seasons=docs.filter(d=>d.get("isCurrent")===true && d.get("status")==="active" && isRegularGalleryCompetition(String(d.get("competitionId")??""))).map(d=>({id:d.id,competitionId:String(d.get("competitionId"))}));
  if (new Set(seasons.map(s=>s.competitionId)).size!==seasons.length) return [];
  return seasons;
}
export async function publishedAlbumsForSeason(season: GallerySeason): Promise<DocumentSnapshot[]> {
  const docs=(await adminDb.collection("galleryAlbums").where("seasonId","==",season.id).get()).docs;
  return docs.filter(d=>isPublishedGalleryAlbum(d,season.id,season.competitionId));
}
export async function galleryLinksForSeason(docs: DocumentSnapshot[], seasonId: string, competitionId: string) {
  const own=docs.filter(d=>isPublishedGalleryAlbum(d,seasonId,competitionId));
  if (!own.some(d=>d.get("phase")==="final")) return galleryLinks(own);
  const seasons=await currentGallerySeasons();
  if (!seasons.some(s=>s.id===seasonId && s.competitionId===competitionId)) return galleryLinks(own.filter(d=>d.get("phase")==="regular"));
  const others=(await Promise.all(seasons.filter(s=>s.id!==seasonId).map(publishedAlbumsForSeason))).flat().filter(d=>d.get("phase")==="final");
  return galleryLinks([...own,...others]);
}
