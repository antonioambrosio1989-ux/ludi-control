/** Visual-only classification: never writes or rewrites any fixture. */
export type BoardFixture = {
  id: string;
  homeTeamId: string | number;
  awayTeamId: string | number;
  matchweek: number;
  calendarMatchweek?: number;
  matchType?: string;
  status: string;
};
export type BoardMark = "scheduled" | "played" | "postponed" | "walkover" | "byeCompleted";
export const BOARD_BYE_ID = "__ludi_bye__";
const pairKey = (a: string, b: string) => [a,b].sort().join("|");
const isBye = (m: BoardFixture) => String(m.homeTeamId) === BOARD_BYE_ID || String(m.awayTeamId) === BOARD_BYE_ID;
const terminal = (m: BoardFixture) => ["played","finished","walkover"].includes(m.status);

export function buildScheduleBoard(matches: readonly BoardFixture[], teamIds: readonly string[]) {
  const members = new Set(teamIds);
  const active = new Set(teamIds.filter(id=>id!==BOARD_BYE_ID));
  const eligible = matches.filter(m => {
    const home=String(m.homeTeamId),away=String(m.awayTeamId);
    return (!m.matchType || m.matchType==="regularSeason") &&
      home!==away && members.has(home) && members.has(away) &&
      (m.status!=="cancelled" || isBye(m));
  });
  const seen=new Set<string>(), byWeek=new Map<number,BoardFixture[]>(), pairs=new Map<string,BoardFixture[]>();
  for (const m of eligible) {
    if (seen.has(m.id)) continue;
    seen.add(m.id);
    // Sporting matchweek for the original round; moving dates/calendar placement
    // must not exchange first and second cycle, or change the bye's round.
    const week=byWeek.get(m.matchweek)??[];week.push(m);byWeek.set(m.matchweek,week);
    const key=pairKey(String(m.homeTeamId),String(m.awayTeamId));
    const list=pairs.get(key)??[];list.push(m);pairs.set(key,list);
  }
  function mark(m: BoardFixture): BoardMark {
    if (isBye(m)) {
      const week=byWeek.get(m.matchweek)??[];
      const games=week.filter(x=>!isBye(x));
      const byeTeam=String(m.homeTeamId)===BOARD_BYE_ID?String(m.awayTeamId):String(m.homeTeamId);
      const participants=games.flatMap(x=>[String(x.homeTeamId),String(x.awayTeamId)]);
      // Fail closed on missing/duplicate fixtures or a recovery still outstanding.
      const complete=active.size>1 && active.size%2===1 &&
        week.filter(isBye).length===1 &&
        games.length===(active.size-1)/2 && games.every(terminal) &&
        new Set(participants).size===participants.length &&
        participants.every(id=>active.has(id)&&id!==byeTeam) &&
        [...active].every(id=>id===byeTeam||participants.includes(id));
      return complete?"byeCompleted":"scheduled";
    }
    if(m.status==="walkover")return "walkover";
    if(m.status==="postponed")return "postponed";
    if(m.status==="played"||m.status==="finished")return "played";
    return "scheduled";
  }
  for(const list of pairs.values())list.sort((a,b)=>a.matchweek-b.matchweek||a.id.localeCompare(b.id));
  return {
    cell(rowIndex:number,columnIndex:number,rowTeamId:string,columnTeamId:string,doubleRound:boolean){
      if(rowIndex===columnIndex||(!doubleRound&&rowIndex>columnIndex))return undefined;
      const list=pairs.get(pairKey(rowTeamId,columnTeamId))??[];
      const fixture=list[rowIndex<columnIndex?0:1];
      return fixture?{mark:mark(fixture),matchweek:fixture.matchweek,fixtureCount:list.length}:undefined;
    },
    extraPairs:[...pairs.values()].filter(list=>list.length>2).length,
  };
}
