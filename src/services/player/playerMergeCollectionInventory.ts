import type { CollectionReference, Firestore } from "firebase-admin/firestore";

// Demo-only bounded discovery. listDocuments includes missing ancestor documents
// with descendants. Discovery is not a transactional namespace snapshot: writers
// bypassing the global mutex remain a release blocker.
export async function discoverPlayerMergeCollections(db: Firestore) {
  const roots = await db.listCollections();
  const all = new Map<string, CollectionReference>();
  let visited = 0;
  let level = roots;
  for (let depth = 0; level.length; depth++) {
    if (depth >= 12 || all.size + level.length > 500) throw new Error("Archivio troppo grande o profondo per la scansione demo.");
    const next: CollectionReference[] = [];
    for (const col of level) {
      all.set(col.path, col);
      const refs = await col.listDocuments();
      visited += refs.length;
      if (refs.length > 500 || visited > 2500) throw new Error("Archivio troppo grande per la scansione demo.");
      for (let offset = 0; offset < refs.length; offset += 16) {
        const children = await Promise.all(refs.slice(offset, offset + 16).map(ref => ref.listCollections()));
        next.push(...children.flat());
        if (all.size + next.length > 500) throw new Error("Troppe sottocollezioni per la scansione demo.");
      }
    }
    level = next;
  }
  return { roots, nestedGroups: [...new Set([...all.values()].filter(col => col.path.includes("/")).map(col => col.id))] };
}
