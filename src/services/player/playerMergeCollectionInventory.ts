import { FieldPath, type CollectionReference, type Firestore, type Query, type QueryDocumentSnapshot, type Transaction } from "firebase-admin/firestore";

// Demo only: bounded traversal. Namespace discovery is not a transactional
// snapshot. Admin SDK writers bypassing the mutex remain a release blocker.
export const INVENTORY_LIMIT = 20000;
export const PAGE_SIZE = 200;
export class MergeScanBudget {
  private visited = 0;
  private readonly deadline = Date.now() + 45000;
  check(count = 0) {
    this.visited += count;
    if (this.visited > INVENTORY_LIMIT) throw new Error("Archivio oltre il limite di scansione demo.");
    if (Date.now() >= this.deadline) throw new Error("Tempo disponibile per la scansione demo esaurito.");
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
    const snapshot = tx ? await tx.get(page) : await page.get();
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

export async function discoverPlayerMergeCollections(db: Firestore) {
  const budget = new MergeScanBudget();
  const roots = await db.listCollections();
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
      const refs = await col.listDocuments();
      budget.check(refs.length);
      for (let offset = 0; offset < refs.length; offset += 32) {
        budget.check();
        const children = await Promise.all(refs.slice(offset, offset + 32).map(ref => ref.listCollections()));
        next.push(...children.flat());
        if (all.size + next.length > 2000) throw new Error("Troppe sottocollezioni per la scansione demo.");
      }
    }
    level = next;
  }
  budget.check();
  return { roots, nestedGroups: [...new Set([...all.values()].filter(col => col.path.includes("/")).map(col => col.id))] };
}
