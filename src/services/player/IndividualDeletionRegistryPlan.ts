/** M04D2: server-side pure partial plan. No SDK, transport, or authorization.
 * Internal before-images may contain private data: NEVER serialize this plan to a client.
 * A complete inventory, immutable snapshot and lossless archive are required at execution.
 */
import { createHash } from "node:crypto";
import { evaluateIndividualPlayerDeletion, type IndividualDeletionEvidence, type DeletionMode } from "./IndividualPlayerDeletionPolicy";
import { normalizeIdentityPart } from "./lineupGuestIdentity";

type Data = Readonly<Record<string, unknown>>;
type Row = { id: string; data: Data };
const roots = ["players","playerPrivateProfiles","seasons","seasonPlayers","finalStagePlayers",
  "historicalPlayerSeasonStats","seasonPlayerKeys","playerIdentityKeys","teamEntries","withdrawalRegistrations"] as const;
type Root = typeof roots[number];
export type DeletionRegistryInventory = Readonly<Record<Root, readonly Row[]>>;
export type RegistryChange = { path: string; before: Data; after: Data | null };
const str = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const id = (v: unknown): v is string => str(v) && v.trim() === v && !v.includes("/") && v !== "." && v !== "..";
const obj = (v: unknown): v is Data => !!v && typeof v === "object" && !Array.isArray(v);
const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const keyFor = (s: string, p: string) => "sp_" + Buffer.from(JSON.stringify([s,p])).toString("base64url");
function tuple(k: string): unknown[] {
  try {
    const t: unknown = JSON.parse(Buffer.from(k.slice(3),"base64url").toString("utf8"));
    return k.startsWith("sp_") && Array.isArray(t) ? t : [];
  } catch { return []; }
}
const scope = (d: Data, c: string) => d.competitionId === undefined || d.competitionId === c;

export function planIndividualDeletionRegistry(e: IndividualDeletionEvidence, mode: DeletionMode, inventory: DeletionRegistryInventory) {
  const decision = evaluateIndividualPlayerDeletion(e,mode);
  const changes: RegistryChange[] = [];
  const issues = new Set<string>();
  const warnings = new Set<string>();
  const result = (status: "PARTIAL_PLAN" | "REVIEW" | "BLOCKED") => ({
    decision, status, changes: status === "PARTIAL_PLAN" ? changes.sort((a,b)=>a.path.localeCompare(b.path)) : [],
    issues: [...issues].sort(), warnings: [...warnings].sort(),
    productionWriteAuthorized: false as const, deletionAuthorized: false as const,
    internalOnly: true as const
  });
  if (!decision.target) return result(decision.classification === "REVIEW" ? "REVIEW" : "BLOCKED");
  const pid=e.playerId, cid=e.competitionId, full=decision.target==="competitionProfile";
  const review = (code: string) => { issues.add(code); };
  if (!id(pid) || !id(cid) || !inventory || roots.some(k => !Array.isArray(inventory[k]))) {
    review("INVENTARIO_INCOMPLETO"); return result("REVIEW");
  }
  for (const k of roots) {
    const rows=inventory[k];
    const validRow = (r: Row) => {
      if (!r || !obj(r.data)) return false;
      if (k!=="teamEntries" && k!=="withdrawalRegistrations") return id(r.id);
      if (typeof r.id!=="string") return false;
      const parts=r.id.split("/");
      return parts.length===4 && parts[0]==="seasons" && id(parts[1]) &&
        parts[2]===k && id(parts[3]) && r.data.seasonId===parts[1] && id(r.data.teamId);
    };
    if (rows.some(r => !validRow(r)) || new Set(rows.map(r=>r.id)).size!==rows.length) {
      review("INVENTARIO_NON_VALIDO:"+k);
    }
  }
  if (issues.size) return result("REVIEW");
  const change = (k: Root,r: Row,after: Data|null=null) => {
    changes.push({path:k+"/"+r.id,before:r.data,after});
  };
  const profile=inventory.players.find(r=>r.id===pid);
  if (!profile || profile.data.competitionId!==cid || !str(profile.data.firstName) || !str(profile.data.lastName) ||
      (profile.data.playerId!==undefined && profile.data.playerId!==pid)) {
    review("PROFILO_NON_VERIFICATO"); return result("REVIEW");
  }
  const p=profile.data;
  if (p.achievements!==undefined && (!Array.isArray(p.achievements) || p.achievements.length)) review("PREMI_PROFILO_DA_VERIFICARE");
  const seasons=new Map(inventory.seasons.map(r=>[r.id,r.data]));
  const career=new Map(e.seasons.map(s=>[s.seasonId,s]));
  const current=inventory.seasons.filter(r=>r.data.competitionId===cid && (r.data.status==="active" || r.data.isCurrent===true));
  if (e.currentSeasonId===null ? current.length!==0 : current.length!==1 || current[0]?.id!==e.currentSeasonId ||
      current[0].data.status!=="active" || current[0].data.isCurrent!==true) review("STAGIONE_CORRENTE_NON_CONFERMATA");
  for (const s of e.seasons) {
    const actual=seasons.get(s.seasonId);
    if (!actual || actual.competitionId!==cid || actual.status!==s.state) review("STAGIONE_NON_CONFERMATA");
  }
  const inTarget=(sid: string)=>full || sid===e.currentSeasonId;
  const seasonOf=(d: Data): string|null => {
    const sid=d.seasonId;
    if (!id(sid) || !scope(d,cid) || seasons.get(sid)?.competitionId!==cid || career.get(sid)?.hasReferences!==true) {
      review("RIFERIMENTO_STAGIONALE_NON_VERIFICATO"); return null;
    }
    return sid;
  };
  const priv=inventory.playerPrivateProfiles.find(r=>r.id===pid);
  if (inventory.playerPrivateProfiles.some(r=>r.id!==pid && r.data.playerId===pid)) review("ALIAS_PROFILO_PRIVATO");
  if (priv && (!scope(priv.data,cid) || priv.data.playerId!==undefined && priv.data.playerId!==pid)) review("PROPRIETA_PRIVATA_NON_VERIFICATA");
  const year=priv?.data.birthYear;
  const validYear=(y: unknown)=>typeof y==="number" && Number.isSafeInteger(y) && y>=1900 && y<=9999;
  if (year!==undefined && year!==null && !validYear(year)) review("ANAGRAFICA_PRIVATA_NON_VERIFICATA");
  if (p.birthYear!==undefined && p.birthYear!==null && (!validYear(p.birthYear) || year!=null && p.birthYear!==year)) review("ANAGRAFICA_NON_VERIFICATA");

  const regular=inventory.seasonPlayers.filter(r=>r.data.playerId===pid);
  const rosterIds=new Set(regular.map(r=>r.id));
  const rosterSeasons=new Set<string>();
  const membershipMatches=new Set<number>();
  for (const k of ["seasonPlayers","finalStagePlayers"] as const) {
    for (const r of inventory[k].filter(r=>r.data.playerId===pid)) {
      const d=r.data,sid=seasonOf(d),tid=d.teamId;
      if (!sid || !id(tid) || !["Portiere","Difensore","Attaccante"].includes(String(d.role))) {review("ROSA_NON_VERIFICATA"); continue;}
      if (k==="seasonPlayers") {
        if (rosterSeasons.has(sid)) review("ROSA_DUPLICATA");
        rosterSeasons.add(sid);
        if (!["active","inactive","transferred","withdrawn"].includes(String(d.status))) review("STATO_ROSA_NON_VERIFICATO");
      }
      const s=seasons.get(sid)!;
      const active=s.status!=="completed";
      const entries=inventory.teamEntries.filter(r=>r.data.seasonId===sid && r.data.teamId===tid);
      const withdrawals=inventory.withdrawalRegistrations.filter(r=>r.data.seasonId===sid && r.data.teamId===tid);
      const w=withdrawals[0]?.data;
      if ((active && entries.length!==1) || entries.length>1 ||
          entries.some(r=>!scope(r.data,cid)||!["active","withdrawn","completed"].includes(String(r.data.status))) ||
          withdrawals.length>1 || (w && (!scope(w,cid) || !["active","cancelled","draft_pending_activation"].includes(String(w.state)) ||
          (w.state==="active" ? w.effectsApplied!==true || !["void_all","retain_and_walkover"].includes(String(w.policy)) : w.effectsApplied===true)))) review("STATO_SQUADRA_NON_VERIFICATO");
      const rosterActive=active && (k==="seasonPlayers"? d.status==="active":s.finalStageClosed!==true);
      const teamActive=active && entries[0]?.data.status==="active" && !(w?.state==="active" && w.effectsApplied===true);
      const phase=k==="seasonPlayers"?"regularSeason":"finalStage";
      const matches=e.memberships.map((m,i)=>({m,i})).filter(({m})=>m.seasonId===sid && m.teamId===tid && m.phase===phase);
      if (matches.length!==1 || membershipMatches.has(matches[0]?.i) ||
          matches[0]?.m.rosterActive!==rosterActive || matches[0]?.m.teamActive!==teamActive) review("EVIDENZA_ROSA_DISCORDE");
      else membershipMatches.add(matches[0].i);
      if (rosterActive && teamActive) review("ROSA_ATTIVA");
      if (inTarget(sid)) change(k,r);
    }
  }
  if (membershipMatches.size!==e.memberships.length) review("EVIDENZA_ROSA_INCOMPLETA");
  const verifiedKeys=new Set<string>();
  for (const r of inventory.seasonPlayerKeys) {
    const [sid,kpid]=tuple(r.id),d=r.data;
    if (kpid!==pid && d.playerId!==pid && ![...rosterIds].some(x=>d.seasonPlayerId===x)) continue;
    const match=regular.find(m=>m.id===d.seasonPlayerId);
    if (!id(sid) || kpid!==pid || d.playerId!==pid || r.id!==keyFor(sid,pid) ||
        d.seasonId!==sid || match?.data.seasonId!==sid || !seasonOf(d) || verifiedKeys.has(sid)) {
      review("CHIAVE_ROSA_INCOERENTE"); continue;
    }
    verifiedKeys.add(sid);
    if (inTarget(sid)) change("seasonPlayerKeys",r);
  }
  for (const sid of rosterSeasons) if (!verifiedKeys.has(sid)) {
    if (seasons.get(sid)?.status==="completed") warnings.add("ROSA_STORICA_SENZA_CHIAVE");
    else review("CHIAVE_ROSA_MANCANTE");
  }
  for (const r of inventory.historicalPlayerSeasonStats.filter(r=>r.data.playerId===pid)) {
    const sid=seasonOf(r.data);
    if (!sid || r.data.competitionId!==cid) {review("STORICO_NON_VERIFICATO");continue;}
    if (inTarget(sid)) change("historicalPlayerSeasonStats",r);
  }
  const nameParts=[normalizeIdentityPart(String(p.firstName)),normalizeIdentityPart(String(p.lastName))];
  for (const r of inventory.playerIdentityKeys.filter(r=>r.data.playerId===pid)) {
    const d=r.data,birth=d.birthYear;
    if (d.competitionId!==cid || !str(d.firstName) || !str(d.lastName) ||
        normalizeIdentityPart(d.firstName)!==nameParts[0] || normalizeIdentityPart(d.lastName)!==nameParts[1] ||
        !(birth===null || validYear(birth)) || (year!=null && birth!==year) ||
        (p.birthYear!=null && birth!==p.birthYear) ||
        r.id!==hash([cid,...nameParts,birth])) {review("CHIAVE_IDENTITA_INCOERENTE");continue;}
    if (full) change("playerIdentityKeys",r);
  }
  if (p.historicalImportSources!==undefined && !Array.isArray(p.historicalImportSources)) review("FONTI_STORICHE_NON_VERIFICATE");
  const sources=Array.isArray(p.historicalImportSources)?p.historicalImportSources:[];
  for (const s of sources) if (!obj(s) || !seasonOf(s) || !str(s.seasonName) || !str(s.fileName)) review("FONTE_STORICA_NON_VERIFICATA");
  if (full) {
    change("players",profile);
    if (priv) change("playerPrivateProfiles",priv);
  } else {
    const remaining=sources.filter(s=>obj(s) && s.seasonId!==e.currentSeasonId);
    if (remaining.length!==sources.length) change("players",profile,{...p,historicalImportSources:remaining});
  }
  if (new Set(changes.map(c=>c.path)).size!==changes.length) review("MODIFICHE_DUPLICATE");
  return result(issues.size?"REVIEW":"PARTIAL_PLAN");
}
