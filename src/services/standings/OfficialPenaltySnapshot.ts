import { deriveStandingsPenalties, type StandingsPenaltyPolicy } from "./StandingsPenalties";
import { readPenaltyRegistry, emptyPenaltyRegistry } from "./StandingsPenaltyRegistry";
import { verifyWithdrawalPublishedSnapshot } from "../withdrawal/WithdrawalPublishedBoundaryRules";
import { selectOfficialWithdrawalInputs } from "../withdrawal/WithdrawalOfficialReadFilter";
import { projectMaturedWalkovers, type WalkoverLedger, type WalkoverAward, type WalkoverClosure } from "../withdrawal/WithdrawalMaturedWalkoverReadModel";

type Inputs = Parameters<typeof deriveStandingsPenalties>[0];
type Fixture = Inputs["matches"][number] & {matchweek:number};
type Report = Inputs["reports"][number] & {id:string};
type Raw = {id:string;data:Record<string,unknown>};
export type OfficialPenaltySnapshot = {
  seasonId:string; season:Record<string,unknown>; registry:unknown;
  entries:Raw[]; matches:Raw[]; reports:Raw[];
  registrations:Raw[]; ledgers:Raw[]; awards:Raw[]; closures:Raw[];
};
const validId=(x:unknown):x is string=>typeof x==="string"&&/^[\w-]{1,128}$/.test(x);
function check(ok:unknown,message:string):asserts ok {if(!ok) throw Error(message);}
function pack(doc:Raw){return {...doc.data,id:doc.id};}
const BYE="__ludi_bye__";
const states=["scheduled","postponed","live","played","finished","walkover","cancelled"];

/** Complete server-side snapshot, same sporting boundary as M03B FIX1.
 * No document is changed, and no private audit data is returned by public callers. */
export function projectOfficialPenaltySnapshot(s:OfficialPenaltySnapshot, proposed?:StandingsPenaltyPolicy){
  check(validId(s.seasonId),"Stagione non valida.");
  const registered=s.entries.map(e=>e.id);
  check(registered.every(id=>validId(id)&&id!==BYE)&&new Set(registered).size===registered.length,"Iscrizioni non valide.");
  const registry=s.registry===undefined?emptyPenaltyRegistry():readPenaltyRegistry(s.registry,registered);
  const policy=proposed??registry.policy;
  const verified=verifyWithdrawalPublishedSnapshot(s.seasonId,s.registrations.map(pack));
  check(verified.every(r=>registered.includes(r.teamId)),"Ritiro senza iscrizione.");
  for(const e of s.entries){
    check((e.data.teamId===undefined||e.data.teamId===e.id)&&
      (e.data.seasonId===undefined||e.data.seasonId===s.seasonId)&&
      ["active","withdrawn","completed"].includes(String(e.data.status)),"Iscrizione incoerente: "+e.id);
    check(e.data.status!=="withdrawn"||verified.some(r=>r.teamId===e.id&&r.state==="active"),"Ritiro non verificato: "+e.id);
  }
  const activeTeamIds=registered.filter(id=>s.entries.some(e=>e.id===id&&e.data.status==="active")&&
    !verified.some(r=>r.teamId===id&&r.state==="active"));
  const effectiveTeamIds=registered.filter(id=>!verified.some(r=>r.teamId===id&&r.state==="active"&&r.policy==="void_all"));
  const rounds=s.season.format==="single_round_robin"?1:s.season.format==="double_round_robin"?2:undefined;
  check(rounds!==undefined,"Formato stagione non verificabile.");
  check(validId(s.season.competitionId),"Competizione non valida.");
  const matches=s.matches.map(d=>{
    const v=d.data;
    check(validId(d.id)&&v.seasonId===s.seasonId&&states.includes(String(v.status))&&
      (v.matchType===undefined||v.matchType==="regularSeason"||v.matchType==="titlePlayoff")&&
      validId(v.homeTeamId)&&validId(v.awayTeamId)&&typeof v.published==="boolean"&&
      (typeof v.date==="string"||v.date===undefined)&&(typeof v.time==="string"||v.time===undefined)&&Number.isSafeInteger(v.matchweek),
      "Gara non valida: "+d.id);
    return {...pack(d),date:v.date??"",time:v.time??""} as unknown as Fixture;
  });
  const ids=new Set(matches.map(m=>m.id));
  const reports=s.reports.filter(d=>{
    const v=d.data, nested=v.data as Record<string,unknown>|undefined;
    return v.status==="published"&&(v.seasonId===s.seasonId||ids.has(d.id)||ids.has(String(v.matchId))||ids.has(String(nested?.matchId)));
  }).map(d=>{
    const v=d.data,nested=v.data as Record<string,unknown>|undefined;
    check(v.matchId===d.id&&nested?.matchId===d.id&&(v.seasonId===undefined||v.seasonId===s.seasonId),
      "Identita tabellino discordante: "+d.id);
    return pack(d) as unknown as Report;
  });
  const selected=selectOfficialWithdrawalInputs({seasonId:s.seasonId,matches,reports,registrations:verified,registrationSnapshotComplete:true});
  check(selected.warnings.length===0,selected.warnings.join("; "));
  const ledgers=s.ledgers.map(d=>({...d.data,teamId:d.id})) as unknown as WalkoverLedger[];
  const awards=s.awards.map(d=>({...d.data,matchId:d.id})) as unknown as WalkoverAward[];
  const closures=s.closures.map(pack) as unknown as WalkoverClosure[];
  const second=s.registrations.filter(d=>d.data.state==="active"&&d.data.policy==="retain_and_walkover");
  for(const d of second){
    const l=ledgers.filter(x=>x.teamId===d.data.teamId);
    check(l.length===1&&l[0].state==="applied"&&l[0].effectsApplied===true&&l[0].policy==="retain_and_walkover"&&
      l[0].activationCommitId===d.data.activationCommitId&&validId(l[0].operationId),"Registro effetti ritiro non verificato.");
  }
  const reportIds=new Set(selected.reports.map(r=>r.matchId));
  check(awards.every(a=>!reportIds.has(a.matchId)),"Tavolino da ritiro con tabellino.");
  const projected=awards.length||second.length?projectMaturedWalkovers({
    seasonId:s.seasonId,matches:selected.matches,
    registrations:s.registrations.map(d=>({seasonId:String(d.data.seasonId),teamId:String(d.data.teamId),
      state:String(d.data.state),effectsApplied:d.data.effectsApplied===true,policy:String(d.data.policy),
      activationCommitId:typeof d.data.activationCommitId==="string"?d.data.activationCommitId:undefined})),
    ledgers,awards,closures,completeSnapshot:true
  }):{matches:selected.matches,maturedMatchIds:[]};
  const result=deriveStandingsPenalties({seasonId:s.seasonId,teamIds:effectiveTeamIds,registeredTeamIds:registered,
    roundsPerPair:rounds,completeSnapshot:true,matches:projected.matches,reports:selected.reports,
    maturedWithdrawalMatchIds:projected.maturedMatchIds,policy});
  check(result.ready&&result.deductions,result.issues.join("; ")||"Penalizzazioni non verificabili.");
  // A void-all withdrawal removes the team from the sporting table. Preserve its
  // manual entries in the registry but do not apply them to the effective table.
  const deductions=[...result.deductions].filter(([id])=>effectiveTeamIds.includes(id))
    .sort(([a],[b])=>a.localeCompare(b)).map(([teamId,points])=>({teamId,points}));
  return {registry,registeredTeamIds:registered,activeTeamIds,effectiveTeamIds,
    deductions,evaluations:result.evaluations,
    sportingMatches:projected.matches,sportingReports:selected.reports};
}
