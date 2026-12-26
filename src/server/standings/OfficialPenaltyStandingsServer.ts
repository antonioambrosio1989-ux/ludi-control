import type {Firestore} from "firebase-admin/firestore";
import {readOfficialPenaltySnapshot} from "./OfficialPenaltySnapshotServer";
import {buildOfficialPenaltyStandings} from "../../services/standings/OfficialPenaltyStandings";
/** No registry means unchanged legacy behavior. Policy and results never use
 * independent reads when configured. No writes or publicly exposed registry. */
export async function getOfficialPenaltyStandings(db:Firestore,seasonId:string,includeHistory=false){
  if(!/^[\w-]{1,128}$/.test(seasonId))throw Error("Stagione non valida.");
  return db.runTransaction(async tx=>{
    const ref=await tx.get(db.doc("standingsPenaltyPolicies/"+seasonId));
    if(!ref.exists)return null;
    const snapshot=await readOfficialPenaltySnapshot(db,tx,seasonId);
    if(snapshot.registry===undefined)throw Error("Registro penalizzazioni incoerente.");
    return buildOfficialPenaltyStandings(snapshot,includeHistory);
  },{readOnly:true});
}
