export const CELEBRATION_MAX_IMAGES = 8;
export const CELEBRATION_MAX_BYTES = 10 * 1024 * 1024;
export type CelebrationImage = { id: string; url: string; ratio: "1:1" | "4:5" | "9:16" };
export function celebrationRatio(width: number, height: number): CelebrationImage["ratio"] | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  const ratio = width / height;
  for (const [label, expected] of [["1:1", 1], ["4:5", 4/5], ["9:16", 9/16]] as const) {
    if (Math.abs(ratio - expected) < 0.005) return label;
  }
  return null;
}
export function readCelebrationImages(value: unknown): CelebrationImage[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const images: CelebrationImage[] = [];
  for (const row of value) {
    if (!row || typeof row.id !== "string" || !row.id || seen.has(row.id) ||
        typeof row.url !== "string" || !/^https:\/\/firebasestorage\.googleapis\.com\//.test(row.url) ||
        !["1:1", "4:5", "9:16"].includes(row.ratio)) continue;
    seen.add(row.id);
    images.push({ id: row.id, url: row.url, ratio: row.ratio });
    if (images.length >= CELEBRATION_MAX_IMAGES) break;
  }
  return images;
}
