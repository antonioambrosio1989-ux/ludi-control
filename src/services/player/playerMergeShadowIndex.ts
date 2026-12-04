import { createHash } from "node:crypto";
import { DocumentReference, FieldValue, GeoPoint, Timestamp, type DocumentData, type Firestore, type Transaction } from "firebase-admin/firestore";
import { canApplyMergeInDemo } from "./playerMergeSafety";

// I5 is shadow instrumentation of real application transactions, not a
// replacement for the exhaustive merge/restore guards. Coverage is ALWAYS partial.
// This namespace must never be initialized in production by this module.
export const SHADOW_REVISION_PATH = "playerMergeShadowIndexState/global";
export const SHADOW_ROWS = "playerMergeShadowIndexRows";
const VERSION = "v3-i6-shadow";
const ID = /^[A-Za-z0-9_-]{1,180}$/;
const MAX_PATH_KEYS = 4096;
const PATH_PREFIX_LENGTH = 8;
const MAX_CHANGES = 150; // leaves room for existing backups + writes + audit
const MAX_HITS = 512;
const MAX_LOOKUP = 150;
const hash = (domain: string, value: string) => createHash("sha256").update(domain + "\0" + value).digest("hex");
export const shadowRowId = (path: string) => hash("path", path);
const identityKey = (id: string) => hash("identity", id);
const requireShadow = (ok: unknown, code: string): void => { if (!ok) throw new Error(code); };

export function shadowIndexEnabled(db: Firestore): boolean {
  const projectId = (db as unknown as { projectId?: unknown }).projectId;
  return process.env.LUDI_PLAYER_MERGE_V3_I5_DEMO === "true" &&
    typeof projectId === "string" && canApplyMergeInDemo(process.env, projectId);
}
function validPath(path: string): boolean {
  const parts = path.split("/");
  return parts.length >= 2 && parts.length % 2 === 0 && parts.every(p => p !== "" && p !== "." && p !== "..") &&
    parts[0] !== SHADOW_ROWS && parts[0] !== SHADOW_REVISION_PATH.split("/")[0];
}

// Match the conservative inventory semantics (exact scalar/map/reference IDs,
// substring matches in path segments). Do not index personal values themselves.
// Candidate extraction includes ID-shaped values even without a current profile.
// Uninstrumented writes and preexisting documents are NOT certified.
function collectKeys(path: string, data: DocumentData, identities?: readonly string[]): string[] {
  requireShadow(validPath(path), "SHADOW_INVALID_PATH");
  const known = identities === undefined ? null : new Set(identities);
  requireShadow(known === null || [...known].every(id => ID.test(id)), "SHADOW_INVALID_IDENTITIES");
  const found = new Set<string>();
  const exact = (value: string) => { if (known ? known.has(value) : ID.test(value)) found.add(value); };
  const parts = path.split("/");
  if (known) for (const id of known) if (parts.some(part => part.includes(id))) found.add(id);
  const walk = (value: unknown, depth: number): void => {
    requireShadow(depth <= 100, "SHADOW_DEPTH");
    if (typeof value === "string") { exact(value); return; }
    if (value === null || typeof value === "number" || typeof value === "boolean") return;
    if (value instanceof DocumentReference) { value.path.split("/").forEach(exact); return; }
    if (value instanceof Timestamp || value instanceof GeoPoint || Buffer.isBuffer(value) || value instanceof Date) return;
    if (value instanceof FieldValue) {
      // A serverTimestamp cannot add a player reference. Reject all other transforms
      // because their eventual stored values are not represented by this input.
      requireShadow(value.isEqual(FieldValue.serverTimestamp()), "SHADOW_UNSUPPORTED_TRANSFORM");
      return;
    }
    if (Array.isArray(value)) { value.forEach(v => walk(v, depth + 1)); return; }
    if (value && typeof value === "object" && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
      for (const [key, child] of Object.entries(value)) { exact(key); walk(child, depth + 1); }
      return;
    }
    throw new Error("SHADOW_UNSUPPORTED_VALUE");
  };
  walk(data, 0);
  requireShadow(found.size <= MAX_HITS, "SHADOW_TOO_MANY_REFERENCES");
  return [...found].map(identityKey).sort();
}

export function collectShadowPlayerKeys(path: string, data: DocumentData, identities: readonly string[]): string[] {
  return collectKeys(path, data, identities);
}

// Candidate keys do not depend on existing player profiles. Prefixes up to eight
// ASCII ID characters cover every possible valid ID substring in a path.
// A prefix hit is only a candidate: lookup verifies the full ID in the source.
export function collectShadowPathKeys(path: string): string[] {
  requireShadow(validPath(path), "SHADOW_INVALID_PATH");
  const keys = new Set<string>();
  for (const part of path.split("/")) {
    for (let start = 0; start < part.length; start++) {
      for (let len = 1; len <= PATH_PREFIX_LENGTH && start + len <= part.length; len++) {
        const candidate = part.slice(start, start + len);
        if (!ID.test(candidate)) break;
        keys.add(hash("path-prefix", candidate));
        requireShadow(keys.size <= MAX_PATH_KEYS, "SHADOW_PATH_KEY_LIMIT");
      }
    }
  }
  return [...keys].sort();
}

export async function readShadowRevision(db: Firestore, tx?: Transaction): Promise<number | null> {
  if (!shadowIndexEnabled(db)) return null;
  const ref = db.doc(SHADOW_REVISION_PATH);
  const snapshot = tx ? await tx.get(ref) : await ref.get();
  if (!snapshot.exists) return 0;
  const epoch: unknown = snapshot.get("epoch");
  if (snapshot.get("version") !== VERSION || snapshot.get("coverage") !== "partial" || snapshot.get("authorization") !== false ||
      typeof epoch !== "number" || !Number.isSafeInteger(epoch) || epoch < 1 || epoch >= Number.MAX_SAFE_INTEGER)
    throw new Error("SHADOW_REVISION_INVALID");
  return epoch;
}

type ShadowContext = { epoch: number };
type ShadowChange = { path: string; after: DocumentData | null };

// Must run BEFORE any writes on the transaction. An expected epoch binds the
// instrumented transaction to its preview, but says nothing about bypass writers.
export async function prepareShadowIndex(db: Firestore, tx: Transaction, expected?: number | null, extraIds: readonly string[] = []): Promise<ShadowContext | null> {
  const epoch = await readShadowRevision(db, tx);
  if (expected !== undefined && expected !== epoch) throw new Error("SHADOW_STALE_PREVIEW");
  if (epoch === null) return null;
  requireShadow(extraIds.every(id => ID.test(id)), "SHADOW_INVALID_IDENTITIES");
  return { epoch };
}

// All index writes are staged on the SAME Firestore transaction as the real
// application writes. Do not call this twice in a transaction. No separate commit.
export function stageShadowIndex(db: Firestore, tx: Transaction, context: ShadowContext | null, changes: readonly ShadowChange[]): void {
  stageShadowIndexWithLimit(db, tx, context, changes, MAX_CHANGES);
}

// Dedicated demo path: exactly one source write per change plus one index
// write and one revision write. The caller must not stage other writes.
export function stageFinalStageRosterShadowIndex(db: Firestore, tx: Transaction, context: ShadowContext | null, changes: readonly ShadowChange[]): void {
  if (!context) return;
  requireShadow(changes.every(change => /^finalStagePlayers\/[A-Za-z0-9_-]{1,180}$/.test(change.path)), "SHADOW_INVALID_PATH");
  stageShadowIndexWithLimit(db, tx, context, changes, 249);
}

function stageShadowIndexWithLimit(db: Firestore, tx: Transaction, context: ShadowContext | null, changes: readonly ShadowChange[], limit: number): void {
  if (!context) return;
  requireShadow(shadowIndexEnabled(db), "SHADOW_DISABLED");
  requireShadow(changes.length > 0 && changes.length <= limit && new Set(changes.map(c => c.path)).size === changes.length, "SHADOW_CHANGE_LIMIT");
  const epoch = context.epoch + 1;
  const rows = changes.map(change => {
    requireShadow(validPath(change.path), "SHADOW_INVALID_PATH");
    return {
      ref: db.collection(SHADOW_ROWS).doc(shadowRowId(change.path)),
      data: change.after === null ? null : {
        version: VERSION, coverage: "partial", authorization: false, epoch,
        documentPath: change.path,
        playerKeys: collectKeys(change.path, change.after),
        pathKeys: collectShadowPathKeys(change.path),
        indexedAt: FieldValue.serverTimestamp(),
      },
    };
  });
  for (const row of rows) {
    if (row.data === null) tx.delete(row.ref);
    else tx.set(row.ref, row.data);
  }
  tx.set(db.doc(SHADOW_REVISION_PATH), {version: VERSION, coverage: "partial", authorization: false, epoch});
}

// Diagnostic only. Verifies the returned rows against the actual document
// updateTime and the requested identity. Absence of rows proves NOTHING about
// uninstrumented writes. Never used to authorize an application operation.
export async function lookupShadowReferences(db: Firestore, playerId: string) {
  requireShadow(shadowIndexEnabled(db) && ID.test(playerId), "SHADOW_DISABLED_OR_INVALID_ID");
  return db.runTransaction(async tx => {
    const epoch = await readShadowRevision(db, tx);
    const key = identityKey(playerId);
    const prefix = hash("path-prefix", playerId.slice(0, PATH_PREFIX_LENGTH));
    const collection = db.collection(SHADOW_ROWS);
    const [exactRows, pathRows] = await Promise.all([
      tx.get(collection.where("playerKeys", "array-contains", key).limit(MAX_LOOKUP + 1)),
      tx.get(collection.where("pathKeys", "array-contains", prefix).limit(MAX_LOOKUP + 1)),
    ]);
    const rows = new Map([...exactRows.docs, ...pathRows.docs].map(row => [row.id, row]));
    requireShadow(rows.size <= MAX_LOOKUP, "SHADOW_LOOKUP_LIMIT");
    const paths: string[] = [];
    for (const row of rows.values()) {
      const path: unknown = row.get("documentPath");
      if (typeof path !== "string" || !validPath(path) || row.id !== shadowRowId(path) || row.get("version") !== VERSION ||
          row.get("authorization") !== false || row.get("coverage") !== "partial" ||
          typeof row.get("epoch") !== "number" || !Number.isSafeInteger(row.get("epoch")) || row.get("epoch") < 1 || epoch === null || row.get("epoch") > epoch)
        throw new Error("SHADOW_INDEX_DRIFT");
      const doc = await tx.get(db.doc(path));
      if (!doc.exists || !doc.updateTime || !row.updateTime || !doc.updateTime.isEqual(row.updateTime)) throw new Error("SHADOW_INDEX_DRIFT");
      if (collectShadowPlayerKeys(path, doc.data()!, [playerId]).includes(key)) paths.push(path);
      else if ((row.get("playerKeys") as unknown[])?.includes(key)) throw new Error("SHADOW_INDEX_DRIFT");
    }
    return {epoch, paths: paths.sort(), coverage: "partial" as const, authorization: false as const};
  });
}
