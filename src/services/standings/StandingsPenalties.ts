/**
 * M03A: pure projection, no Firestore writes.
 * A complete, season-scoped sporting inventory (including unpublished fixtures)
 * and the verified effective competition membership are required for automatic
 * deductions. Never infer the season length from the imported matchweeks.
 */
export type AutomaticPenaltyRule = {
  lastMatches: number;
  pointsPerLoss: number;
};
export type ManualPenalty = { teamId: string; points: number };
export type StandingsPenaltyPolicy = {
  version: 1;
  manual: readonly ManualPenalty[];
  automatic?: AutomaticPenaltyRule;
};
type Fixture = {
  id: string;
  seasonId: string;
  matchType?: string;
  homeTeamId: string | number;
  awayTeamId: string | number;
  date: string;
  time: string;
  status: string;
  published: boolean;
  homeScore?: number;
  awayScore?: number;
};
type Report = {
  matchId: string;
  seasonId?: string;
  status: string;
  data: {
    matchId: string;
    status: string;
    homeScore: number;
    awayScore: number;
    walkoverWinnerTeamId?: string | number;
  };
};
export type PenaltyEvaluation = {
  matchId: string;
  loserTeamId: string;
  remainingIncludingMatch: number;
  points: number;
};
export type PenaltyProjection = {
  ready: boolean;
  issues: string[];
  evaluations: PenaltyEvaluation[];
  /** Absent on ambiguous inputs: do not publish partial deductions. */
  deductions?: ReadonlyMap<string, number>;
};
const B = "__ludi_bye__";
const MAX_POINTS = 1000;
const validId = (v: string) => !!v && v !== B && !v.includes("/") && v === v.trim();
const validPoints = (v: number, min: number) => Number.isSafeInteger(v) && v >= min && v <= MAX_POINTS;
const sameRule = (a: AutomaticPenaltyRule, b: AutomaticPenaltyRule) =>
  a.lastMatches === b.lastMatches && a.pointsPerLoss === b.pointsPerLoss;

export function validatePenaltyPolicy(policy: StandingsPenaltyPolicy, teamIds: readonly string[]): StandingsPenaltyPolicy {
  if (policy.version !== 1 || !Array.isArray(policy.manual)) throw Error("Policy penalizzazioni non valida.");
  const teams = new Set(teamIds);
  if (teams.size !== teamIds.length || teamIds.some(id => !validId(id))) throw Error("Iscrizioni non valide.");
  const used = new Set<string>();
  const manual = policy.manual.map(row => {
    if (!teams.has(row.teamId) || used.has(row.teamId) || !validPoints(row.points, 1))
      throw Error("Penalizzazione manuale non valida o duplicata.");
    used.add(row.teamId);
    return { teamId: row.teamId, points: row.points };
  }).sort((a,b) => a.teamId.localeCompare(b.teamId));
  const automatic = policy.automatic;
  if (automatic && (!Number.isInteger(automatic.lastMatches) || automatic.lastMatches < 0 ||
    automatic.lastMatches > 5 || !validPoints(automatic.pointsPerLoss, automatic.lastMatches === 0 ? 0 : 1) ||
    (automatic.lastMatches === 0 && automatic.pointsPerLoss !== 0)))
    throw Error("Regola automatica non valida (0-5 partite; zero disattiva la regola).");
  return {version:1, manual, ...(automatic ? {automatic:{lastMatches:automatic.lastMatches,pointsPerLoss:automatic.pointsPerLoss}} : {})};
}
/** A confirmed automatic rule, including zero, is immutable for that season. */
export function assertAutomaticPenaltyRuleUnchanged(previous: StandingsPenaltyPolicy | undefined, next: StandingsPenaltyPolicy): void {
  if (previous?.automatic && (!next.automatic || !sameRule(previous.automatic, next.automatic)))
    throw Error("La regola automatica stagionale e' gia confermata.");
}
function dateKey(match: Fixture): string | undefined {
  const d = match.date, t = match.time;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) return;
  const ms = Date.parse(d + "T" + t + ":00Z");
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0,16) !== d+"T"+t) return;
  // Compare civil fixture date/time, not publication time or matchweek.
  return d+"T"+t;
}
function hasScore(home: unknown, away: unknown): home is number {
  return typeof home === "number" && typeof away === "number" &&
    Number.isSafeInteger(home) && Number.isSafeInteger(away) && home >= 0 && away >= 0;
}
function pair(a: string, b: string) { return JSON.stringify([a,b].sort()); }
export function deriveStandingsPenalties(input: {
  seasonId: string;
  /** All teams in the effective sporting schedule: void-all withdrawals removed,
   * retain-and-walkover teams retained. Supplied by trusted boundary. */
  teamIds: readonly string[];
  /** Number of encounters per pair, from verified sporting format. */
  roundsPerPair: 1 | 2;
  completeSnapshot: boolean;
  matches: readonly Fixture[];
  reports: readonly Report[];
  policy: StandingsPenaltyPolicy;
  /** Teams no longer active can retain previous manual deductions; registration
   * membership for manual rules can differ from the effective fixture membership. */
  registeredTeamIds?: readonly string[];
  /** Synthetic withdrawal results are authenticated upstream; may count as
   * resolved fixtures but are not ordinary published walkover sanctions. */
  maturedWithdrawalMatchIds?: readonly string[];
}): PenaltyProjection {
  const policy = validatePenaltyPolicy(input.policy, input.registeredTeamIds ?? input.teamIds);
  const deductions = new Map(policy.manual.map(r => [r.teamId,r.points]));
  const rule = policy.automatic;
  if (!rule || rule.lastMatches === 0) return {ready:true,issues:[],evaluations:[],deductions};
  const issues: string[] = [];
  if (!input.completeSnapshot) issues.push("Inventario stagionale non completo.");
  if (!validId(input.seasonId)) issues.push("Stagione non valida.");
  const teams = new Set(input.teamIds);
  const registrations = new Set(input.registeredTeamIds ?? input.teamIds);
  if (teams.size !== input.teamIds.length || teams.size < 2 ||
      [...teams].some(id => !validId(id) || !registrations.has(id)) ||
      ![1,2].includes(input.roundsPerPair)) issues.push("Formato o squadre effettive non validi.");
  const expectedPerTeam = (teams.size - 1) * input.roundsPerPair;
  const seen = new Set<string>();
  const pairs = new Map<string,number>();
  const reportMap = new Map<string,Report>();
  for (const r of input.reports) {
    if (r.status !== "published") continue;
    if (r.seasonId !== undefined && r.seasonId !== input.seasonId) {
      issues.push("Tabellino di altra stagione: "+r.matchId); continue;
    }
    if (reportMap.has(r.matchId)) issues.push("Tabellino duplicato: "+r.matchId);
    reportMap.set(r.matchId,r);
  }
  const matured = new Set(input.maturedWithdrawalMatchIds ?? []);
  const resolved: {id:string;home:string;away:string;key:string;loser?:string}[] = [];
  for (const m of input.matches) {
    if (m.seasonId !== input.seasonId) {issues.push("Partita di altra stagione: "+m.id);continue;}
    if (!validId(m.id) || seen.has(m.id)) {issues.push("ID gara non valido o duplicato: "+m.id);continue;}
    seen.add(m.id);
    if ((m.matchType ?? "regularSeason") !== "regularSeason") continue;
    const home=String(m.homeTeamId), away=String(m.awayTeamId);
    if (home===B || away===B) continue;
    if (home===away || !teams.has(home) || !teams.has(away)) {issues.push("Accoppiamento non valido: "+m.id);continue;}
    if (m.status==="cancelled") {issues.push("Annullamento non risolto dal confine ritiri: "+m.id);continue;}
    const p=pair(home,away);
    const count=(pairs.get(p)??0)+1;
    pairs.set(p,count);
    if(count>input.roundsPerPair) issues.push("Accoppiamento eccedente: "+m.id);
    if (["scheduled","postponed","live"].includes(m.status)) {
      if(reportMap.has(m.id)) issues.push("Tabellino pubblicato su partita non conclusa: "+m.id);
      continue;
    }
    if (!["played","finished","walkover"].includes(m.status)) {issues.push("Stato sconosciuto: "+m.id);continue;}
    const key=dateKey(m);
    if(!key){issues.push("Data/orario effettivo non certificabile: "+m.id);continue;}
    const r=reportMap.get(m.id);
    if(!m.published){issues.push("Gara conclusa non pubblicata: "+m.id);continue;}
    if(r && (r.data.matchId!==m.id || !hasScore(r.data.homeScore,r.data.awayScore))) {
      issues.push("Tabellino incoerente: "+m.id);continue;
    }
    if(m.status==="walkover") {
      const winner=String(r?.data.walkoverWinnerTeamId ?? "");
      if(!r || r.data.status!=="walkover" ||
         !((winner===home && r.data.homeScore>r.data.awayScore) ||
           (winner===away && r.data.awayScore>r.data.homeScore))) {
        issues.push("Tavolino senza vincitore ufficiale coerente: "+m.id);continue;
      }
      resolved.push({id:m.id,home,away,key,loser:winner===home?away:home});
    } else {
      if (r && !["played","finished"].includes(r.data.status)) {issues.push("Stato tabellino discordante: "+m.id);continue;}
      if (!r && (m.status!=="finished" || !hasScore(m.homeScore,m.awayScore))) {
        issues.push("Risultato concluso non verificato: "+m.id);continue;
      }
      // A withdrawal-generated finished fixture is resolved for the schedule,
      // but does not produce an ordinary walkover penalty.
      resolved.push({id:m.id,home,away,key});
    }
    if(matured.has(m.id) && m.status!=="finished") issues.push("Maturazione ritiro incoerente: "+m.id);
  }
  for(const id of matured) if(!seen.has(id)) issues.push("Maturazione ritiro senza gara: "+id);
  for(const id of reportMap.keys()) if(!seen.has(id)) issues.push("Tabellino orfano: "+id);
  // Missing (not yet generated) pairs are deliberately included in expectedPerTeam.
  // They cannot reduce the number of matches still to be played.
  const playedBefore = new Map<string,number>();
  const lastKey = new Map<string,string>();
  const evaluations: PenaltyEvaluation[]=[];
  for(const m of [...resolved].sort((a,b)=>a.key.localeCompare(b.key)||a.id.localeCompare(b.id))){
    for(const id of [m.home,m.away]){
      if(lastKey.get(id)===m.key) issues.push("Due gare della stessa squadra nello stesso orario: "+id);
      lastKey.set(id,m.key);
    }
    if(m.loser){
      const remaining=expectedPerTeam-(playedBefore.get(m.loser)??0);
      if(remaining<1) issues.push("Numero gare residue incoerente: "+m.id);
      evaluations.push({matchId:m.id,loserTeamId:m.loser,remainingIncludingMatch:remaining,
        points:remaining>=1 && remaining<=rule.lastMatches ? rule.pointsPerLoss:0});
    }
    for(const id of [m.home,m.away]) playedBefore.set(id,(playedBefore.get(id)??0)+1);
  }
  if(issues.length) return {ready:false,issues:[...new Set(issues)],evaluations:[]};
  for(const e of evaluations) if(e.points) deductions.set(e.loserTeamId,(deductions.get(e.loserTeamId)??0)+e.points);
  return {ready:true,issues:[],evaluations,deductions};
}
/** Equal positive totals use the same symbol; ascending totals get increasing stars. */
export function buildPenaltyLegend(rows: readonly {teamId:string;penaltyPoints?:number}[]) {
  const values=[...new Set(rows.map(r=>r.penaltyPoints??0).filter(p=>p>0))].sort((a,b)=>a-b);
  const legend=values.map((points,i)=>({points,marker:"*".repeat(i+1)}));
  const byTeam=new Map<string,string>();
  for(const row of rows) {
    const marker=legend.find(v=>v.points===row.penaltyPoints)?.marker;
    if(marker) byTeam.set(row.teamId,marker);
  }
  return {legend,byTeam};
}
