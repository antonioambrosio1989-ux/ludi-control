export const CELEBRATION_MAX_IMAGES = 8;
export const CELEBRATION_MAX_BYTES = 10 * 1024 * 1024;
const CELEBRATION_DRAFT_MAX_AGE_MS = 12 * 60 * 60 * 1000;
export function isFreshCelebrationDraft(startedAt: number, now: number): boolean {
  const age = now - startedAt;
  return Number.isFinite(age) && age >= 0 && age < CELEBRATION_DRAFT_MAX_AGE_MS;
}
export type CelebrationImage = { id: string; url: string; ratio: "1:1" | "4:5" | "9:16" };
export function celebrationRatio(width: number, height: number): CelebrationImage["ratio"] | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  const ratio = width / height;
  for (const [label, expected] of [["1:1", 1], ["4:5", 4/5], ["9:16", 9/16]] as const) {
    if (Math.abs(ratio - expected) < 0.005) return label;
  }
  return null;
}
// UploadThing uses both the historical utfs.io and app-specific ufs.sh hosts.
export function celebrationUploadKey(value: unknown): string | null {
  if (typeof value !== "string" || value !== value.trim()) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
    const host = url.hostname;
    if (host !== "utfs.io" && host !== "ufs.sh" && !host.endsWith(".ufs.sh")) return null;
    const match = url.pathname.match(/^\/f\/([^/]+)\/?$/);
    if (!match) return null;
    const key = decodeURIComponent(match[1]);
    return /^[A-Za-z0-9_-]+$/.test(key) ? key : null;
  } catch { return null; }
}

export function celebrationImageUrlAllowed(value: unknown): value is string {
  if (typeof value !== "string") return false;
  return /^https:\/\/firebasestorage\.googleapis\.com\//.test(value) || celebrationUploadKey(value) !== null;
}

export function readCelebrationImages(value: unknown): CelebrationImage[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const images: CelebrationImage[] = [];
  for (const row of value) {
    if (!row || typeof row.id !== "string" || !row.id || seen.has(row.id) ||
        !celebrationImageUrlAllowed(row.url) ||
        !["1:1", "4:5", "9:16"].includes(row.ratio)) continue;
    seen.add(row.id);
    images.push({ id: row.id, url: row.url, ratio: row.ratio });
    if (images.length >= CELEBRATION_MAX_IMAGES) break;
  }
  return images;
}
