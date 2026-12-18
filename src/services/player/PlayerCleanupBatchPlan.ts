import { planPlayerCleanupArchive, cleanupContains, E4_MAX_CHANGES, type CleanupDocument, type CleanupArchiveChange } from "./PlayerCleanupArchivePlan";

export const E7_MAX_PLAYERS=5;
export const E7_MAX_CHANGES=E4_MAX_CHANGES;
export function validateCleanupBatchIds(ids:readonly string[]) {
  if(!Array.isArray(ids)||ids.length<1||ids.length>E7_MAX_PLAYERS||
    ids.some(id=>typeof id!=="string"||!/^[A-Za-z0-9_-]{1,180}$/.test(id))||
    new Set(ids).size!==ids.length)throw Error("E7_INVALID_SELECTION");
  return [...ids].sort();
}

/** No mutations or authorization. All profiles must independently pass the E4
 * checks on the original snapshot; no selected deletion can hide another
 * candidate's blocking reference. Shared reports compose on a working copy. */
export function planPlayerCleanupBatch(documents:CleanupDocument[],competitionId:string,ids:readonly string[],contains=cleanupContains) {
  const ordered=validateCleanupBatchIds(ids);
  const originals=new Map(documents.map(d=>[d.path,d]));
  if(originals.size!==documents.length)throw Error("E7_DUPLICATE_PATH");
  const independently=ordered.map(id=>planPlayerCleanupArchive(documents,competitionId,id,contains));
  const working=new Map(originals);
  const changes=new Map<string,CleanupArchiveChange>();
  for(const id of ordered){
    const p=planPlayerCleanupArchive([...working.values()],competitionId,id,contains);
    for(const c of p.changes){
      const first=originals.get(c.path);
      if(!first)throw Error("E7_UNEXPECTED_PATH");
      changes.set(c.path,{path:c.path,before:first.data,after:c.after});
      if(c.after===null)working.delete(c.path);else working.set(c.path,{path:c.path,data:c.after});
    }
  }
  if(changes.size>E7_MAX_CHANGES)throw Error("E7_CHANGE_LIMIT");
  const temporaryIds=independently.flatMap(p=>p.temporaryIds);
  if(new Set(temporaryIds).size!==temporaryIds.length)throw Error("E7_TEMP_COLLISION");
  const deletedIds=[...ordered,...[...changes.values()].filter(c=>c.after===null).map(c=>c.path.split("/")[1])];
  for(const d of working.values())if(deletedIds.some(id=>d.path.includes(id)||contains(d.data,id)))throw Error("E7_REMAINING_REFERENCE:"+d.path);
  return {playerIds:ordered,competitionId,appearances:independently.map(p=>({playerId:p.playerId,count:p.appearances})),temporaryIds,
    changes:[...changes.values()].sort((a,b)=>a.path.localeCompare(b.path)),deletionAuthorized:false as const};
}
