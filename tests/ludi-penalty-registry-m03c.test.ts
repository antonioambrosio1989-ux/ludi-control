import { describe, it, expect } from "vitest";
import { emptyPenaltyRegistry, readPenaltyRegistry, planPenaltyChange } from "../src/services/standings/StandingsPenaltyRegistry";
const teams=["a","b","c"],active=["a","b"];
const manual=(expectedRevision:number,points:number,teamId="a")=>({kind:"manual",expectedRevision,points,teamId});
const automatic=(expectedRevision:number,lastMatches:number,pointsPerLoss:number)=>({kind:"automatic",expectedRevision,lastMatches,pointsPerLoss,confirmation:"CONFERMA REGOLA"});
const plan=(current:ReturnType<typeof emptyPenaltyRegistry>,command:unknown)=>planPenaltyChange(current,command,teams,active);
describe("registro penalizzazioni",()=>{
  it("assegna, sostituisce e revoca il totale manuale senza cumulare duplicati",()=>{
    const first=plan(emptyPenaltyRegistry(),manual(0,2)).next;
    const second=plan(first,manual(1,3)).next;
    expect(second.policy.manual).toEqual([{teamId:"a",points:3}]);
    expect(plan(second,manual(2,3)).changed).toBe(false);
    expect(plan(second,manual(2,0)).next.policy.manual).toEqual([]);
  });
  it("blocca versioni obsolete e squadre non attive",()=>{
    const first=plan(emptyPenaltyRegistry(),manual(0,2)).next;
    expect(()=>plan(first,manual(0,4))).toThrow();
    expect(()=>plan(first,manual(1,4,"c"))).toThrow();
    expect(()=>plan(first,manual(1,4,"other"))).toThrow();
  });
  it("regola automatica confermata una sola volta, anche con zero",()=>{
    for(const [n,p] of [[0,0],[3,2]]) {
      const first=plan(emptyPenaltyRegistry(),automatic(0,n,p)).next;
      expect(plan(first,automatic(1,n,p)).changed).toBe(false);
      expect(()=>plan(first,automatic(1,4,3))).toThrow();
      expect(plan(first,manual(1,5)).next.policy.automatic).toEqual({lastMatches:n,pointsPerLoss:p});
    }
  });
  it("rifiuta comandi e documenti corrotti",()=>{
    for(const cmd of [automatic(0,0,1),automatic(0,3,0),automatic(0,6,2),manual(0,-1),manual(0,1.5),
      {...automatic(0,3,2),confirmation:""}, {...manual(0,3),seasonId:"altra"}])
      expect(()=>plan(emptyPenaltyRegistry(),cmd)).toThrow();
    for(const bad of [{revision:0,policy:{version:1,manual:[]}}, {revision:1,policy:{version:1,manual:[],automatic:null}},
      {revision:1,policy:{version:1,manual:[{teamId:"other",points:2}]}}])
      expect(()=>readPenaltyRegistry(bad,teams)).toThrow();
  });
});
