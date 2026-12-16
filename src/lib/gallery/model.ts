export type GalleryMatch = {
  id: string;
  phase: "regular" | "final";
  publicMatchSlug?: string;
  publicCompetitionSlug?: string;
  date: string;
  time: string;
  homeTeamId: string;
  awayTeamId: string;
  homeName: string;
  awayName: string;
  homeLogo: string;
  awayLogo: string;
};
export type GalleryAlbum = GalleryMatch & {
  albumId: string;
  href?: string;
  competitionId: string;
  seasonId: string;
  status: "draft" | "published" | "publishing" | "withdrawing" | "deleting";
  uploadUntil?: number;
  deletionJob?: { kind: "photos" | "album"; processed: number; total: number };
  publicationJob?: {kind: "publish" | "withdraw"; processed: number; total: number};
  publicPrefix?: string;
  publicStorageBytes?: number;
  publicCoverUrl?: string | null;
  photoCount: number;
  storageBytes?: number;
  coverPhotoId: string | null;
};
export const galleryIdPattern = /^[a-zA-Z0-9_-]{1,180}$/;
export function galleryAlbumId(seasonId: string, phase: GalleryMatch["phase"], matchId: string) {
  return `${seasonId.length}_${seasonId}_${phase}_${matchId}`;
}
