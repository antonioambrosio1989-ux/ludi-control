/* eslint-disable @typescript-eslint/no-require-imports */
// Generated from src/services/player/playerMergeShadowIndex.ts and demo gate in playerMergeSafety.ts. Keep in sync.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.shadowRowId = exports.SHADOW_ROWS = exports.SHADOW_REVISION_PATH = void 0;
exports.shadowIndexEnabled = shadowIndexEnabled;
exports.collectShadowPlayerKeys = collectShadowPlayerKeys;
exports.collectShadowPathKeys = collectShadowPathKeys;
exports.readShadowRevision = readShadowRevision;
exports.prepareShadowIndex = prepareShadowIndex;
exports.stageShadowIndex = stageShadowIndex;
const node_crypto_1 = require("node:crypto");
const firestore_1 = require("firebase-admin/firestore");
const DEMO_PROJECT = "demo-ludi-player-merge-v3";
function canApplyMergeInDemo(env, projectId) {
    return env.NODE_ENV === "test" && env.LUDI_PLAYER_MERGE_ENABLED === "true" &&
        env.LUDI_PLAYER_MERGE_V3_DEMO === "true" && projectId === DEMO_PROJECT &&
        /^(127\.0\.0\.1|localhost):[0-9]+$/.test(env.FIRESTORE_EMULATOR_HOST ?? "");
}
// I5 is shadow instrumentation of real application transactions, not a
// replacement for the exhaustive merge/restore guards. Coverage is ALWAYS partial.
// This namespace must never be initialized in production by this module.
exports.SHADOW_REVISION_PATH = "playerMergeShadowIndexState/global";
exports.SHADOW_ROWS = "playerMergeShadowIndexRows";
const VERSION = "v3-i6-shadow";
const ID = /^[A-Za-z0-9_-]{1,180}$/;
const MAX_PATH_KEYS = 4096;
const PATH_PREFIX_LENGTH = 8;
const MAX_CHANGES = 150; // leaves room for existing backups + writes + audit
const MAX_HITS = 512;
const MAX_LOOKUP = 150;
const hash = (domain, value) => (0, node_crypto_1.createHash)("sha256").update(domain + "\0" + value).digest("hex");
const shadowRowId = (path) => hash("path", path);
exports.shadowRowId = shadowRowId;
const identityKey = (id) => hash("identity", id);
const requireShadow = (ok, code) => { if (!ok)
    throw new Error(code); };
function shadowIndexEnabled(db) {
    const projectId = db.projectId;
    return process.env.LUDI_PLAYER_MERGE_V3_I5_DEMO === "true" &&
        typeof projectId === "string" && canApplyMergeInDemo(process.env, projectId);
}
function validPath(path) {
    const parts = path.split("/");
    return parts.length >= 2 && parts.length % 2 === 0 && parts.every(p => p !== "" && p !== "." && p !== "..") &&
        parts[0] !== exports.SHADOW_ROWS && parts[0] !== exports.SHADOW_REVISION_PATH.split("/")[0];
}
// Match the conservative inventory semantics (exact scalar/map/reference IDs,
// substring matches in path segments). Do not index personal values themselves.
// Candidate extraction includes ID-shaped values even without a current profile.
// Uninstrumented writes and preexisting documents are NOT certified.
function collectKeys(path, data, identities) {
    requireShadow(validPath(path), "SHADOW_INVALID_PATH");
    const known = identities === undefined ? null : new Set(identities);
    requireShadow(known === null || [...known].every(id => ID.test(id)), "SHADOW_INVALID_IDENTITIES");
    const found = new Set();
    const exact = (value) => { if (known ? known.has(value) : ID.test(value))
        found.add(value); };
    const parts = path.split("/");
    if (known)
        for (const id of known)
            if (parts.some(part => part.includes(id)))
                found.add(id);
    const walk = (value, depth) => {
        requireShadow(depth <= 100, "SHADOW_DEPTH");
        if (typeof value === "string") {
            exact(value);
            return;
        }
        if (value === null || typeof value === "number" || typeof value === "boolean")
            return;
        if (value instanceof firestore_1.DocumentReference) {
            value.path.split("/").forEach(exact);
            return;
        }
        if (value instanceof firestore_1.Timestamp || value instanceof firestore_1.GeoPoint || Buffer.isBuffer(value) || value instanceof Date)
            return;
        if (value instanceof firestore_1.FieldValue) {
            // A serverTimestamp cannot add a player reference. Reject all other transforms
            // because their eventual stored values are not represented by this input.
            requireShadow(value.isEqual(firestore_1.FieldValue.serverTimestamp()), "SHADOW_UNSUPPORTED_TRANSFORM");
            return;
        }
        if (Array.isArray(value)) {
            value.forEach(v => walk(v, depth + 1));
            return;
        }
        if (value && typeof value === "object" && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
            for (const [key, child] of Object.entries(value)) {
                exact(key);
                walk(child, depth + 1);
            }
            return;
        }
        throw new Error("SHADOW_UNSUPPORTED_VALUE");
    };
    walk(data, 0);
    requireShadow(found.size <= MAX_HITS, "SHADOW_TOO_MANY_REFERENCES");
    return [...found].map(identityKey).sort();
}
function collectShadowPlayerKeys(path, data, identities) {
    return collectKeys(path, data, identities);
}
// Candidate keys do not depend on existing player profiles. Prefixes up to eight
// ASCII ID characters cover every possible valid ID substring in a path.
// A prefix hit is only a candidate: lookup verifies the full ID in the source.
function collectShadowPathKeys(path) {
    requireShadow(validPath(path), "SHADOW_INVALID_PATH");
    const keys = new Set();
    for (const part of path.split("/")) {
        for (let start = 0; start < part.length; start++) {
            for (let len = 1; len <= PATH_PREFIX_LENGTH && start + len <= part.length; len++) {
                const candidate = part.slice(start, start + len);
                if (!ID.test(candidate))
                    break;
                keys.add(hash("path-prefix", candidate));
                requireShadow(keys.size <= MAX_PATH_KEYS, "SHADOW_PATH_KEY_LIMIT");
            }
        }
    }
    return [...keys].sort();
}
async function readShadowRevision(db, tx) {
    if (!shadowIndexEnabled(db))
        return null;
    const ref = db.doc(exports.SHADOW_REVISION_PATH);
    const snapshot = tx ? await tx.get(ref) : await ref.get();
    if (!snapshot.exists)
        return 0;
    const epoch = snapshot.get("epoch");
    if (snapshot.get("version") !== VERSION || snapshot.get("coverage") !== "partial" || snapshot.get("authorization") !== false ||
        typeof epoch !== "number" || !Number.isSafeInteger(epoch) || epoch < 1 || epoch >= Number.MAX_SAFE_INTEGER)
        throw new Error("SHADOW_REVISION_INVALID");
    return epoch;
}
// Must run BEFORE any writes on the transaction. An expected epoch binds the
// instrumented transaction to its preview, but says nothing about bypass writers.
async function prepareShadowIndex(db, tx, expected, extraIds = []) {
    const epoch = await readShadowRevision(db, tx);
    if (expected !== undefined && expected !== epoch)
        throw new Error("SHADOW_STALE_PREVIEW");
    if (epoch === null)
        return null;
    requireShadow(extraIds.every(id => ID.test(id)), "SHADOW_INVALID_IDENTITIES");
    return { epoch };
}
// All index writes are staged on the SAME Firestore transaction as the real
// application writes. Do not call this twice in a transaction. No separate commit.
function stageShadowIndex(db, tx, context, changes) {
    if (!context)
        return;
    requireShadow(shadowIndexEnabled(db), "SHADOW_DISABLED");
    requireShadow(changes.length > 0 && changes.length <= MAX_CHANGES && new Set(changes.map(c => c.path)).size === changes.length, "SHADOW_CHANGE_LIMIT");
    const epoch = context.epoch + 1;
    const rows = changes.map(change => {
        requireShadow(validPath(change.path), "SHADOW_INVALID_PATH");
        return {
            ref: db.collection(exports.SHADOW_ROWS).doc((0, exports.shadowRowId)(change.path)),
            data: change.after === null ? null : {
                version: VERSION, coverage: "partial", authorization: false, epoch,
                documentPath: change.path,
                playerKeys: collectKeys(change.path, change.after),
                pathKeys: collectShadowPathKeys(change.path),
                indexedAt: firestore_1.FieldValue.serverTimestamp(),
            },
        };
    });
    for (const row of rows) {
        if (row.data === null)
            tx.delete(row.ref);
        else
            tx.set(row.ref, row.data);
    }
    tx.set(db.doc(exports.SHADOW_REVISION_PATH), { version: VERSION, coverage: "partial", authorization: false, epoch });
}
