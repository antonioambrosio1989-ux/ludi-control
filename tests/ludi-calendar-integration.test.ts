import { describe, it, expect } from "vitest";
import { getCalendarMatchweek, hasCalendarOverride, latestCalendarMatches } from "@/src/services/calendar/CalendarPlacement";
const m = (id: string, matchweek: number, calendarMatchweek?: number, matchType = "regularSeason") =>
  Object.freeze({ id, matchweek, calendarMatchweek, matchType, matchweekId: `mw${matchweek}`, homeScore: 3, awayScore: 8 });
describe("C3B proiezione organizzativa", () => {
  it("spostamento in avanti: ultima giornata organizzativa", () => {
    const moved = m("a",2,11), legacy = m("b",10), dest = m("c",11);
    expect(latestCalendarMatches([legacy, moved, dest])).toEqual([moved,dest]);
    expect(moved.matchweek).toBe(2); expect(moved.matchweekId).toBe("mw2");
  });
  it("spostamento indietro dell'ultima giornata sportiva", () => {
    const moved = m("a",11,2), latest = m("b",10);
    expect(latestCalendarMatches([moved,latest])).toEqual([latest]);
  });
  it("non duplica e non modifica i riferimenti", () => {
    const a=m("a",2,11); expect(latestCalendarMatches([a])[0]).toBe(a);
    expect(() => latestCalendarMatches([a,a])).toThrow();
  });
  it("fallback legacy, valore uguale e spareggio", () => {
    expect(hasCalendarOverride(m("a",2))).toBe(false);
    expect(hasCalendarOverride(m("a",2,2))).toBe(false);
    expect(hasCalendarOverride(m("a",2,11,"titlePlayoff"))).toBe(false);
    expect(getCalendarMatchweek(m("a",2,11,"titlePlayoff"))).toBe(2);
    expect(latestCalendarMatches([])).toEqual([]);
  });
});

import { prepareReorganization, validateReorganization, type ReorganizationMatch } from "@/src/services/calendar/LudiCalendarReorganization";
const r = (id:string, matchweek:number, homeTeamId:string, awayTeamId:string, extra: Partial<ReorganizationMatch>={}) : ReorganizationMatch => ({
 id,matchweek,homeTeamId,awayTeamId,status:"played",published:true,date:"2026-10-12",time:"21:30",homeScore:3,awayScore:2,...extra
});
describe("C3B pianificazione su calendario gia riorganizzato", () => {
  it("parte dalla collocazione organizzativa conservando l'originale", () => {
    const matches = [r("ab",1,"A","B",{calendarMatchweek:2}),r("cd",1,"C","D",{calendarMatchweek:2}),r("ac",2,"A","C",{calendarMatchweek:1}),r("bd",2,"B","D",{calendarMatchweek:1})];
    const before = JSON.stringify(matches);
    const model = prepareReorganization({teamIds:["A","B","C","D"],withdrawnTeamIds:[],matches,targetMatchweek:3});
    expect(model.errors).toEqual([]);
    expect(model.movable.find(e=>e.id==="ab")?.week).toBe(2);
    expect(validateReorganization(model,{moves:[{matchId:"ab",toMatchweek:3},{matchId:"cd",toMatchweek:3}],fixtures:[{matchweek:2,homeTeamId:"A",awayTeamId:"D"},{matchweek:2,homeTeamId:"B",awayTeamId:"C"}],replacedMatchIds:[]})).toEqual([]);
    expect(JSON.stringify(matches)).toBe(before);
  });
  it("blocca collocazione fra andata e ritorno", () => {
    const model = prepareReorganization({teamIds:["A","B","C","D"],withdrawnTeamIds:[],matches:[r("ab",1,"A","B",{calendarMatchweek:4})],targetMatchweek:4,format:"double_round_robin",firstReturnMatchweek:4});
    expect(model.errors.some(e=>e.includes("gironi"))).toBe(true);
  });
  it("blocca collocazione di riposi e gare ritirate", () => {
    const model=prepareReorganization({teamIds:["A","B","C"],withdrawnTeamIds:["X"],matches:[r("bye",1,"A","__ludi_bye__",{calendarMatchweek:2,status:"cancelled"}),r("withdrawn",1,"B","X",{calendarMatchweek:2})],targetMatchweek:2});
    expect(model.errors.filter(e=>e.includes("gara protetta"))).toHaveLength(2);
  });
});
