import type { Firestore, Transaction, QuerySnapshot } from "firebase-admin/firestore";
import { projectOfficialPenaltySnapshot, type OfficialPenaltySnapshot } from "../../services/standings/OfficialPenaltySnapshot";
import type { StandingsPenaltyPolicy } from "../../services/standings/StandingsPenalties";
import { emptyPenaltyRegistry } from "../../services/standings/StandingsPenaltyRegistry";

const raw=(s:QuerySnapshot)=>s.docs.map(d=>({id:d.id,data:d.data()}));

/** Internal trusted backend only. Same transaction for all input documents.
 * Read all compact published report references to include legacy rows without
 * seasonId, including malformed references; no player data is selected. */
export async function readOfficialPenaltySnapshot(db:Firestore,tx:Transaction,seasonId:string):Promise<OfficialPenaltySnapshot>{
  if(!/^[\w-]{1,128}$/.test(seasonId))throw Error("Stagione non valida.");
  const season=db.doc("seasons/"+seasonId);
  const [s,reg,entries,matches,reports,withdrawals,ledgers,awards,closures]=await Promise.all([
    tx.get(season),tx.get(db.doc("standingsPenaltyPolicies/"+seasonId)),
    tx.get(season.collection("teamEntries").select("teamId","seasonId","status")),
    tx.get(db.collection("matches").where("seasonId","==",seasonId).select("seasonId","matchType","matchweek","homeTeamId","awayTeamId","date","time","status","published","homeScore","awayScore")),
    tx.get(db.collection("matchReports").where("status","==","published").select("seasonId","matchId","status","data.matchId","data.status","data.homeScore","data.awayScore","data.walkoverWinnerTeamId")),
    tx.get(season.collection("withdrawalRegistrations")),
    tx.get(season.collection("withdrawalEffectLedgers")),
    tx.get(season.collection("withdrawalWalkoverAwards")),
    tx.get(season.collection("officialMatchweekClosures")),
  ]);
  if(!s.exists)throw Error("SEASON_NOT_FOUND");
  return {seasonId,season:s.data()!,registry:reg.exists?reg.data():undefined,entries:raw(entries),matches:raw(matches),
    reports:raw(reports),registrations:raw(withdrawals),ledgers:raw(ledgers),awards:raw(awards),closures:raw(closures)};
}

/** No policy -> no sporting scan, historical seasons unchanged. */
export async function getOfficialPenaltyProjection(db:Firestore,seasonId:string,proposed?:StandingsPenaltyPolicy){
  if(!/^[\w-]{1,128}$/.test(seasonId))throw Error("Stagione non valida.");
  return db.runTransaction(async tx=>{
    const ref=await tx.get(db.doc("standingsPenaltyPolicies/"+seasonId));
    if(!ref.exists&&!proposed){
      const season=await tx.get(db.doc("seasons/"+seasonId));
      if(!season.exists)throw Error("SEASON_NOT_FOUND");
      return {registry:emptyPenaltyRegistry(),deductions:[],evaluations:[],registeredTeamIds:[],activeTeamIds:[],effectiveTeamIds:[]};
    }
    return projectOfficialPenaltySnapshot(await readOfficialPenaltySnapshot(db,tx,seasonId),proposed);
  },{readOnly:true});
}
