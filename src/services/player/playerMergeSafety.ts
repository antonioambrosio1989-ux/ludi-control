import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import { Timestamp, GeoPoint } from "firebase-admin/firestore";

export const DEMO_PROJECT = "demo-ludi-player-merge-v3";

export function canApplyMergeInDemo(env: NodeJS.ProcessEnv, projectId: string): boolean {
  return env.NODE_ENV === "test" && env.LUDI_PLAYER_MERGE_ENABLED === "true" &&
    env.LUDI_PLAYER_MERGE_V3_DEMO === "true" && projectId === DEMO_PROJECT &&
    /^(127\.0\.0\.1|localhost):[0-9]+$/.test(env.FIRESTORE_EMULATOR_HOST ?? "");
}

// Type-tagged canonical form: no collision between string, number, map or Firestore values.
function canonical(value: unknown): unknown {
  if (value === null) return ["null"];
  if (typeof value === "string" || typeof value === "boolean") return [typeof value,value];
  if (typeof value === "number") return ["number",Object.is(value,-0) ? "-0" : String(value)];
  if (value instanceof Timestamp) return ["timestamp",value.seconds,value.nanoseconds];
  if (value instanceof GeoPoint) return ["geo",value.latitude,value.longitude];
  if (Buffer.isBuffer(value)) return ["bytes",value.toString("base64")];
  if (Array.isArray(value)) return ["array",value.map(canonical)];
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    return ["map",Object.entries(value).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([k,v]) => [k,canonical(v)])];
  }
  throw new Error("Tipo di dato non certificato per l'unione: operazione bloccata.");
}

export function mergePlanDigest(uid: string,target: string,source: string,
  documents: {path:string;operation:string;before:unknown}[]): string {
  const sorted = [...documents].sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return createHash("sha256").update(JSON.stringify(canonical({version:"v3-a",uid,target,source,documents:sorted}))).digest("hex");
}

// A legacy private-profile set may have been a no-op on Cloud Firestore.
// Never accept a newer timestamp, even if the data is identical.
export function isLegacyPrivateNoOp(before: unknown, sourceBefore: unknown, current: unknown,
  updated: Pick<Timestamp, "seconds" | "nanoseconds"> | undefined,
  commit: Pick<Timestamp, "seconds" | "nanoseconds">): boolean {
  if (!updated || !(updated.seconds < commit.seconds ||
    (updated.seconds === commit.seconds && updated.nanoseconds < commit.nanoseconds))) return false;
  const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype;
  if (!plain(before) || !plain(sourceBefore) || !plain(current)) return false;
  if (before.birthYear != null && sourceBefore.birthYear != null && Number(before.birthYear) !== Number(sourceBefore.birthYear)) return false;
  const expected = {...sourceBefore, ...before};
  if (before.birthYear == null && sourceBefore.birthYear != null) expected.birthYear = sourceBefore.birthYear;
  return isDeepStrictEqual(expected, before) && isDeepStrictEqual(current, before);
}
