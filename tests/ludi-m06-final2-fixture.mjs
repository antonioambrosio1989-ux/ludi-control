import {createHash} from "node:crypto";
import {recoveryFingerprint} from "../src/services/match/MatchIdentityRecovery.ts";
export function fixture(n=1) {
 const mid="demo"+n,oldId="old"+n,teamId="team-a",seasonId="league-one_2026-27",role="Attaccante",name="Demo "+n;
 const digest=createHash("sha256").update(JSON.stringify(["league-one",mid,oldId])).digest("hex");
 const newId=["__ludi_temp_lineup_guest__",teamId,"recovered-"+digest,role,name].map(encodeURIComponent).join("|");
 const match={seasonId,date:"2026-10-06",homeTeamId:teamId,awayTeamId:"team-b",status:"played"};
 const p={playerId:oldId,teamId,status:"rated",vote:6.5,goals:1,assists:1,yellowCards:1,redCards:0};
 const data={matchId:mid,status:"played",homeScore:2,awayScore:1,homePresentPlayerIds:[oldId,"other"],awayPresentPlayerIds:["rival"],performances:{[oldId]:p},goals:[{scorerPlayerId:oldId,teamId,minute:12,type:"action"},{scorerPlayerId:"other",assistPlayerId:oldId,teamId,minute:15,type:"action"}],mvpPlayerId:"other"};
 const after=structuredClone(data);after.homePresentPlayerIds[0]=newId;delete after.performances[oldId];after.performances[newId]={...p,playerId:newId};after.goals[0].scorerPlayerId=newId;after.goals[1].assistPlayerId=newId;
 const current={matchId:mid,seasonId,status:"published",version:2,data,assistReview:{state:"completed"}};
 const item={path:"matchReports/"+mid,version:2,updateTime:"synthetic",seasonId,date:match.date,homeTeamId:teamId,awayTeamId:match.awayTeamId,teamId,oldId,newId,name,role,beforeFingerprint:recoveryFingerprint(data),afterFingerprint:recoveryFingerprint(after)};
 return {mid,current,match,item,after};
}
