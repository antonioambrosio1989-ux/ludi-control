export function expiryReason(album, seasons, now = Date.now()) {
  const old = seasons.find(s => s.id === album.seasonId);
  if (!old || !album.competitionId || old.competitionId !== album.competitionId) return null;
  const active = seasons.filter(s => s.competitionId === album.competitionId && s.status === 'active' && s.isCurrent === true);
  if (active.length !== 1 || old.status !== 'completed' || old.isCurrent !== false) return null;
  const next = active[0];
  if (!Number.isInteger(old.startYear) || old.startYear < 1900 || !Number.isInteger(next.startYear) || next.startYear !== old.startYear + 1 || next.id === old.id) return null;
  if (!['draft','published'].includes(album.status) || album.deletionJob || album.publicationJob || Number(album.uploadUntil ?? 0) > now) return null;
  return next.id;
}
export function orphanReason(object, albums, photos, now = Date.now()) {
  const match = object.key.match(object.kind === 'private' ? /^gallery\/staging\/([\w-]+)\/([a-f0-9]{64})\/(thumb\.webp|preview\.webp|hd\.jpg)$/ : /^gallery\/published\/([\w-]+)\/([a-f0-9-]{36})\/([a-f0-9]{64})\/(thumb\.webp|preview\.webp)$/);
  if (!match || !Number.isFinite(object.modified) || now-object.modified < 86400000) return null;
  const album = albums.get(match[1]);
  if (!album) return 'Album assente: verifica manuale';
  if (!['draft','published'].includes(album.status) || album.deletionJob || album.publicationJob || Number(album.uploadUntil ?? 0)>now) return null;
  if (!photos.has(album.id)) return null;
  const photoId = match[object.kind === 'private' ? 2 : 3];
  if (!photos.get(album.id).has(photoId)) return 'Foto senza documento: verifica manuale';
  if (object.kind === 'public' && (album.status === 'draft' || (album.status === 'published' && album.publicRunId && album.publicRunId !== match[2]))) return 'Copia pubblica non corrente: verifica manuale';
  return null;
}
