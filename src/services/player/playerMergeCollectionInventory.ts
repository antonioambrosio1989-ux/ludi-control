import { FieldPath, type CollectionReference, type Firestore, type Query, type QueryDocumentSnapshot, type Transaction } from "firebase-admin/firestore";

// Demo only: bounded traversal. Namespace discovery is not a transactional
// snapshot. Admin SDK writers bypassing the mutex remain a release blocker.
export const INVENTORY_LIMIT = 20000;
export const PAGE_SIZE = 200;
export const DISCOVERY_CONCURRENCY = 16;
export const MERGE_WORK_BUDGET_MS = 45000;
export const INVENTORY_READINESS_BUDGET_MS = 240000;
export class MergeReadMetrics {
  documentsScanned = 0;
  queryPages = 0;
  collectionDiscoveryCalls = 0;
  documentListCalls = 0;
  listedDocumentRefs = 0;
  transactionAttempts = 0;
  private readonly started = Date.now();
  private readonly budgetMs: number;
  constructor(mode: "merge" | "inventory-readiness" = "merge") {
    this.budgetMs = mode === "inventory-readiness" ? INVENTORY_READINESS_BUDGET_MS : MERGE_WORK_BUDGET_MS;
  }
  checkDeadline() {
    if (Date.now() - this.started >= this.budgetMs)
      throw new Error("Tempo disponibile per l’operazione Player Merge esaurito. Verificare lo stato prima di riprovare.");
  }
  summary() {
    return { documentsScanned: this.documentsScanned, queryPages: this.queryPages,
      collectionDiscoveryCalls: this.collectionDiscoveryCalls, documentListCalls: this.documentListCalls,
      listedDocumentRefs: this.listedDocumentRefs, transactionAttempts: this.transactionAttempts,
      durationMs: Date.now() - this.started, budgetMs: this.budgetMs };
  }
}
// SDK retry exhaustion may wrap gRPC code 8 in a timeout error.
export function isMergeQuotaError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as {code?: unknown; message?: unknown};
  return e.code === 8 || e.code === "8" || e.code === "RESOURCE_EXHAUSTED" || e.code === "resource-exhausted" ||
    (typeof e.message === "string" && /\b8 RESOURCE_EXHAUSTED:\s*Quota exceeded\b/i.test(e.message));
}
export class MergeScanBudget {
  constructor(readonly metrics = new MergeReadMetrics()) {}
  private visited = 0;
  check(count = 0) {
    this.visited += count;
    if (this.visited > INVENTORY_LIMIT) throw new Error("Archivio oltre il limite di scansione demo.");
    this.metrics.checkDeadline();
  }
}

// Explicit document-name cursor, never offset. Transaction reads stay within
// the existing restore transaction; no partial restore or truncated result.
export async function* scanMergePages(query: Query, budget: MergeScanBudget, tx?: Transaction): AsyncGenerator<QueryDocumentSnapshot[]> {
  const ordered = query.orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
  let cursor: QueryDocumentSnapshot | undefined;
  for (;;) {
    budget.check();
    const page = cursor ? ordered.startAfter(cursor) : ordered;
    budget.metrics.queryPages++;
    const snapshot = tx ? await tx.get(page) : await page.get();
    budget.metrics.documentsScanned += snapshot.size;
    budget.check(snapshot.size);
    if (snapshot.empty) return;
    yield snapshot.docs;
    if (snapshot.size < PAGE_SIZE) return;
    cursor = snapshot.docs[snapshot.docs.length - 1];
  }
}
export async function readMergePages(query: Query, budget: MergeScanBudget) {
  const docs: QueryDocumentSnapshot[] = [];
  for await (const page of scanMergePages(query, budget)) docs.push(...page);
  return { docs };
}

export async function discoverPlayerMergeCollections(db: Firestore, metrics = new MergeReadMetrics()) {
  const budget = new MergeScanBudget(metrics);
  budget.check();
  metrics.collectionDiscoveryCalls++;
  const roots = await db.listCollections();
  budget.check();
  const all = new Map<string, CollectionReference>();
  let level = roots;
  for (let depth = 0; level.length; depth++) {
    budget.check();
    if (depth >= 12 || all.size + level.length > 2000) throw new Error("Archivio troppo grande o profondo per la scansione demo.");
    const next: CollectionReference[] = [];
    for (const col of level) {
      budget.check();
      all.set(col.path, col);
      // listDocuments includes missing ancestors; query pagination alone does not.
      // SDK materializes this list; bounded after retrieval, not a streaming RPC.
      metrics.documentListCalls++;
      const refs = await col.listDocuments();
      metrics.listedDocumentRefs += refs.length;
      budget.check(refs.length);
      // Bounded workers: stop scheduling on the first failure, but drain
      // outstanding SDK requests before allowing the caller to release its lock.
      // Preserve document order and discover every ancestor, including missing ones.
      const discovered: CollectionReference[][] = new Array(refs.length);
      let cursor = 0;
      let childCount = 0;
      let failure: { error: unknown } | undefined;
      async function worker() {
        while (!failure && cursor < refs.length) {
          try {
            budget.check();
            const index = cursor++;
            metrics.collectionDiscoveryCalls++;
            const children = await refs[index].listCollections();
            budget.check();
            childCount += children.length;
            if (all.size + next.length + childCount > 2000) throw new Error("Troppe sottocollezioni per la scansione demo.");
            discovered[index] = children;
          } catch (error) {
            if (!failure) failure = { error };
          }
        }
      }
      await Promise.all(Array.from({length: Math.min(refs.length, DISCOVERY_CONCURRENCY)}, () => worker()));
      if (failure) throw failure.error;
      for (const children of discovered) next.push(...children);
    }
    level = next;
  }
  budget.check();
  return { roots, nestedGroups: [...new Set([...all.values()].filter(col => col.path.includes("/")).map(col => col.id))] };
}

// A collection-group query includes root documents with the same collection ID.
// Share only within a single operation; never cache across requests/transactions.
export function mergeRestoreQueries(db: Firestore, roots: CollectionReference[], groups: string[]): Query[] {
  const names = new Set(groups);
  return [...roots.filter(root => !names.has(root.id)), ...Array.from(names, name => db.collectionGroup(name))];
}
export function mergeRootAndGroupReader(db: Firestore, budget: MergeScanBudget, groups: string[]) {
  const names = new Set(groups);
  const cached = new Map<string, Promise<{docs: QueryDocumentSnapshot[]}>>();
  function group(name: string) {
    let result = cached.get(name);
    if (!result) {
      result = readMergePages(db.collectionGroup(name), budget);
      cached.set(name, result);
    }
    return result;
  }
  async function root(col: CollectionReference) {
    if (!names.has(col.id)) return readMergePages(col, budget);
    const result = await group(col.id);
    return {docs: result.docs.filter(doc => doc.ref.path.split("/").length === 2 && doc.ref.path.split("/")[0] === col.id)};
  }
  return {root, group};
}

// Only immutable backups belonging to an already restored V3 audit qualify.
// Active audits, orphan backups and similarly named collections remain blockers.
export function isRestoredMergeBackup(doc: QueryDocumentSnapshot, audit: QueryDocumentSnapshot | undefined): boolean {
  const parts = doc.ref.path.split("/");
  if (parts.length !== 4 || parts[0] !== "playerMergeAudits" || parts[2] !== "playerMergeBackupDocuments" || !audit || audit.ref.path !== parts.slice(0,2).join("/")) return false;
  const a = audit.data(), b = doc.data();
  return a.version === "v3-d2c2" && a.status === "restored" && !!a.restoredAt &&
    Array.isArray(a.affectedPaths) && a.affectedPaths.includes(b.path) &&
    ((b.operation === "create" && b.existed === false && b.before === null) ||
      (["set", "delete"].includes(b.operation) && b.existed === true && !!b.before && typeof b.before === "object" && !Array.isArray(b.before))) &&
    !!audit.createTime && !!doc.createTime?.isEqual(audit.createTime) && !!doc.updateTime?.isEqual(audit.createTime);
}
