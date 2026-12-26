/** Reuses the existing client/server exclusion by playerMergeTombstones/{id}.
 * A competition profile has its own global document ID; season-only deletion
 * must never place a global tombstone on a historical profile. */
type Data=Readonly<Record<string,unknown>>;
const id=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,180}$/.test(v);
const uuid=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
export const INDIVIDUAL_TOMBSTONE_KIND="individual-player-deletion-v1";
export function individualDeletionTombstone(playerId:string,competitionId:string,archiveId:string){
 if(!id(playerId)||!id(competitionId)||!uuid(archiveId))throw Error("E1_TOMBSTONE");
 return {path:"playerMergeTombstones/"+playerId,before:null,after:{kind:INDIVIDUAL_TOMBSTONE_KIND,playerId,competitionId,archiveId}};
}
export function isIndividualDeletionTombstone(path:string,v:unknown):v is Data{
 if(!v||typeof v!=="object"||Array.isArray(v))return false;
 const d=v as Data;
 return Object.keys(d).sort().join(",")==="archiveId,competitionId,kind,playerId"&&d.kind===INDIVIDUAL_TOMBSTONE_KIND&&id(d.playerId)&&id(d.competitionId)&&uuid(d.archiveId)&&path==="playerMergeTombstones/"+d.playerId;
}

/** One season only. A later legitimate reinstatement should explicitly
 * restore the archived season; no ordinary write may silently remove this guard. */
export const INDIVIDUAL_SEASON_TOMBSTONE_ROOT="individualPlayerSeasonTombstones";
export const INDIVIDUAL_SEASON_TOMBSTONE_KIND="individual-player-season-deletion-v1";
export function individualSeasonTombstonePath(seasonId:string,playerId:string){
 if(!id(seasonId)||!id(playerId))throw Error("E1_TOMBSTONE");
 return INDIVIDUAL_SEASON_TOMBSTONE_ROOT+"/sp_"+Buffer.from(JSON.stringify([seasonId,playerId]),"utf8").toString("base64url");
}
export function individualSeasonDeletionTombstone(playerId:string,competitionId:string,seasonId:string,archiveId:string){
 if(!id(competitionId)||!uuid(archiveId))throw Error("E1_TOMBSTONE");
 return {path:individualSeasonTombstonePath(seasonId,playerId),before:null,after:{kind:INDIVIDUAL_SEASON_TOMBSTONE_KIND,playerId,competitionId,seasonId,archiveId}};
}
export function isIndividualSeasonDeletionTombstone(path:string,v:unknown):v is Data & {playerId:string;seasonId:string;competitionId:string;archiveId:string}{
 if(!v||typeof v!=="object"||Array.isArray(v))return false;
 const d=v as Data;
 return Object.keys(d).sort().join(",")==="archiveId,competitionId,kind,playerId,seasonId"&&d.kind===INDIVIDUAL_SEASON_TOMBSTONE_KIND&&id(d.playerId)&&id(d.seasonId)&&id(d.competitionId)&&uuid(d.archiveId)&&path===individualSeasonTombstonePath(d.seasonId,d.playerId);
}
export function isIndividualDeletionMarker(path:string,data:unknown){
 return isIndividualDeletionTombstone(path,data)||isIndividualSeasonDeletionTombstone(path,data);
}
export function isIndividualDeletionMarkerPath(path:string){
 return path.startsWith("playerMergeTombstones/")||path.startsWith(INDIVIDUAL_SEASON_TOMBSTONE_ROOT+"/");
}
/** Read via the same trusted transaction as the proposed write.
 * Read errors propagate; a malformed existing marker also blocks. Not yet wired. */
export async function assertIndividualSeasonReferencesAvailable(
 readExists:(path:string)=>Promise<boolean>,seasonId:string,playerIds:readonly string[]
){
 if(!id(seasonId)||!Array.isArray(playerIds)||!playerIds.every(id))throw Error("E1_TOMBSTONE");
 const blocked=await Promise.all([...new Set(playerIds)].map(pid=>readExists(individualSeasonTombstonePath(seasonId,pid))));
 if(blocked.some(v=>v!==false))throw Error("INDIVIDUAL_SEASON_ARCHIVED");
}
