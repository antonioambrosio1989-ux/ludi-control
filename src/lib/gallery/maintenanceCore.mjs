// Pure policy and step orchestration. No credentials, SDK imports or side effects at import time.
export const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,400}$/.test(value);
const validPhoto = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const validRun = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
const nonNegativeInt = value => Number.isSafeInteger(value) && value >= 0;

export function expirySuccessor(album, seasons, now = Date.now(), existingJobId = null) {
  if (!validId(album.id) || !validId(album.competitionId) || !validId(album.seasonId)) return null;
  if (existingJobId === null) {
    if (!['draft', 'published'].includes(album.status) || album.maintenanceJobId) return null;
  } else if (album.status !== 'maintenanceDeleting' || album.maintenanceJobId !== existingJobId) return null;
  if (album.publicationJob || album.deletionJob) return null;
  const until = album.uploadUntil ?? 0;
  if (!nonNegativeInt(until) || until > now) return null;
  const old = seasons.find(s => s.id === album.seasonId);
  if (!old || old.competitionId !== album.competitionId || old.status !== 'completed' || old.isCurrent !== false) return null;
  const active = seasons.filter(s => s.competitionId === album.competitionId && s.status === 'active' && s.isCurrent === true);
  if (active.length !== 1) return null;
  const next = active[0];
  if (!validId(next.id) || next.id === old.id || !Number.isInteger(old.startYear) || old.startYear < 1900 || !Number.isInteger(next.startYear) || next.startYear !== old.startYear + 1) return null;
  return next.id;
}

export function albumPrefix(kind, albumId) {
  if (!validId(albumId) || !['private', 'public'].includes(kind)) throw new Error('PREFIX_INVALID');
  return `gallery/${kind === 'private' ? 'staging' : 'published'}/${albumId}/`;
}
export function validAlbumObject(kind, albumId, key) {
  const prefix = albumPrefix(kind, albumId);
  if (typeof key !== 'string' || !key.startsWith(prefix)) return false;
  const parts = key.slice(prefix.length).split('/');
  if (kind === 'private') return parts.length === 2 && validPhoto(parts[0]) && ['thumb.webp', 'preview.webp', 'hd.jpg'].includes(parts[1]);
  return parts.length === 3 && validRun(parts[0]) && validPhoto(parts[1]) && ['thumb.webp', 'preview.webp'].includes(parts[2]);
}

export function validPage(kind, albumId, page) {
  if (!Array.isArray(page.objects) || (page.truncated && page.objects.length === 0) || page.objects.length > 300) throw new Error('R2_PAGE_INVALID');
  const keys = new Set();
  for (const object of page.objects) {
    if (!validAlbumObject(kind, albumId, object.key) || !nonNegativeInt(object.bytes) || keys.has(object.key)) throw new Error('R2_KEY_OR_SIZE_INVALID');
    keys.add(object.key);
  }
  return page.objects;
}

// Adapter must validate the current lease and season context in a transaction on
// every assertReady, advance and deleteMetadata. A failed operation is never
// considered complete. Listing always starts from the beginning of the prefix.
export async function executeMaintenanceStep(job, io) {
  await io.assertReady(job);
  if (job.phase === 'public' || job.phase === 'private') {
    const kind = job.phase;
    const objects = validPage(kind, job.albumId, await io.list(kind, albumPrefix(kind, job.albumId)));
    if (!objects.length) return io.advance(job, { phase: kind === 'public' ? 'private' : 'metadata', objects: 0, bytes: 0 });
    await io.assertReady(job);
    await io.remove(kind, objects.map(o => o.key));
    return io.advance(job, { phase: kind, objects: objects.length, bytes: objects.reduce((sum, o) => sum + o.bytes, 0) });
  }
  if (job.phase !== 'metadata') throw new Error('INVALID_PHASE');
  // Recheck both buckets before each metadata batch and before finalizing.
  for (const kind of ['public', 'private']) {
    const objects = validPage(kind, job.albumId, await io.list(kind, albumPrefix(kind, job.albumId)));
    if (objects.length) return io.advance(job, { phase: kind, objects: 0, bytes: 0 });
  }
  return io.deleteMetadata(job);
}
