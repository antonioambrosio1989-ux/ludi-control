import {createHash} from "node:crypto";
import type {Firestore} from "firebase-admin/firestore";
import type {JobBinding} from "./PlayerCleanupAutonomousJobs";

const clean=(value:unknown):string=>typeof value==="string"&&value.trim().length<=160?value.trim():"";
function displayName(playerId:string,data:unknown){
  if(!data||typeof data!=="object"||Array.isArray(data))return null;
  const {firstName,lastName}=data as Record<string,unknown>;
  const name=[clean(lastName),clean(firstName)].filter(Boolean).join(" ");
  return name?{playerId,name}:null;
}
// Caller must supply the binding returned by getStoredJob after ownership checks.
// Read only; never expose backup contents or use these labels for authorization.
export async function loadCleanupDisplayNames(db:Firestore,binding:JobBinding){
  const ids=binding.playerIds;
  if(ids.length<1||ids.length>5||new Set(ids).size!==ids.length||
      !ids.every(id=>/^[A-Za-z0-9_-]{1,180}$/.test(id)))return [];
  const batchId="batch-"+createHash("sha256").update(JSON.stringify([...ids].sort())).digest("hex");
  const audit=await db.doc("playerCleanupFinalAudits/"+batchId).get();
  const names:{playerId:string;name:string}[]=[];
  if(audit.exists){
    const paths:unknown=audit.get("changes");
    if(audit.get("kind")!=="cleanup-final-v1"||audit.get("batchId")!==batchId||
      audit.get("competitionId")!==binding.competitionId||
      JSON.stringify(audit.get("playerIds"))!==JSON.stringify([...ids].sort())||
      !["completed","restored"].includes(audit.get("status"))||!audit.createTime||
      !Array.isArray(paths)||paths.length<1||paths.length>45)return [];
    for(const id of ids){
      const path="players/"+id;
      const indexes=paths.flatMap((c,i)=>c&&c.path===path&&c.removed===true?[i]:[]);
      if(indexes.length!==1)continue;
      const backup=await audit.ref.collection("backups").doc(String(indexes[0])).get();
      if(!backup.exists||backup.get("path")!==path||
          !backup.createTime?.isEqual(audit.createTime)||!backup.updateTime?.isEqual(audit.createTime))continue;
      const name=displayName(id,backup.get("before"));if(name)names.push(name);
    }
    return names;
  }
  // An archive plan not yet executed uses the active profile; a restore never
  // substitutes the active profile for a missing historical audit.
  if(binding.action!=="archive")return [];
  const profiles=await db.getAll(...ids.map(id=>db.doc("players/"+id)));
  for(const profile of profiles){
    const name=displayName(profile.id,profile.data());if(name)names.push(name);
  }
  return names;
}
