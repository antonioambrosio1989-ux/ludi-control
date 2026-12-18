import type { CleanupDocument } from "../src/services/player/PlayerCleanupArchivePlan";
export const competition="league-one";
export function fixture(tag:string){
  const a="cleanup-e4-fixture-e7-"+tag+"-alpha",b="cleanup-e4-fixture-e7-"+tag+"-beta";
  const sid="e7-season-"+tag,mid="e7-match-"+tag;
  const report={matchId:mid,status:"played",homeScore:2,awayScore:0,homePresentPlayerIds:[a,b,"registered"],awayPresentPlayerIds:[],
    mvpPlayerId:"registered",performances:{
      [a]:{playerId:a,teamId:"home",status:"rated",role:"Attaccante",vote:7,goals:1,assists:1,yellowCards:0,redCards:0},
      [b]:{playerId:b,teamId:"home",status:"rated",role:"Difensore",vote:8,goals:1,assists:1,yellowCards:0,redCards:0}},
    goals:[{id:"g1",teamId:"home",scorerPlayerId:a,assistPlayerId:b,type:"action",minute:1},{id:"g2",teamId:"home",scorerPlayerId:b,assistPlayerId:a,type:"action",minute:2}]};
  const rows:CleanupDocument[]=[
    {path:"players/"+a,data:{firstName:"Mario",lastName:"Rossi",competitionId:competition}},
    {path:"players/"+b,data:{firstName:"Luca",lastName:"Verdi",competitionId:competition}},
    {path:"playerPrivateProfiles/"+a,data:{birthYear:1991}},
    {path:"playerPrivateProfiles/"+b,data:{birthYear:1992}},
    {path:"seasons/"+sid,data:{status:"active",competitionId:competition}},
    {path:"matches/"+mid,data:{seasonId:sid,status:"played",homeTeamId:"home",awayTeamId:"away",homeScore:2,awayScore:0}},
    {path:"matchReports/"+mid,data:{matchId:mid,seasonId:sid,status:"published",version:1,data:report}},
    {path:"matchReports/"+mid+"/versions/1",data:{matchId:mid,seasonId:sid,version:1,data:structuredClone(report)}},
  ];
  for(const [idx,id] of [a,b].entries()){
    const roster="e7-roster-"+tag+"-"+idx,key="sp_"+Buffer.from(JSON.stringify([sid,id])).toString("base64url");
    rows.push({path:"seasonPlayers/"+roster,data:{seasonId:sid,playerId:id,teamId:"home",status:"inactive",role:idx===0?"Attaccante":"Difensore"}},
      {path:"seasonPlayerKeys/"+key,data:{seasonId:sid,playerId:id,seasonPlayerId:roster}});
  }
  for(const r of rows)r.data.syntheticCleanupFixture=true;
  return {a,b,sid,mid,rows,matchPath:"matches/"+mid,reportPath:"matchReports/"+mid};
}
