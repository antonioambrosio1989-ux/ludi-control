import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

type Obj = Record<string, unknown>;
function obj(x: unknown): Obj {
  if (!x || typeof x !== "object" || Array.isArray(x)) throw Error("INVALID_RECOVERY_DATA");
  return x as Obj;
}
function requireTrue(x: unknown, code = "INVALID_RECOVERY_DATA"): asserts x {
  if (!x) throw Error(code);
}
function canonical(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(canonical);
  if (x && typeof x === "object") {
    requireTrue(Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null);
    return Object.fromEntries(Object.keys(x).sort().map(k => [k, canonical((x as Obj)[k])]));
  }
  requireTrue(x === null || typeof x === "string" || typeof x === "boolean" || (typeof x === "number" && Number.isFinite(x)));
  return x;
}
export function recoveryFingerprint(x: unknown): string {
  return createHash("sha256").update(JSON.stringify(canonical(x))).digest("hex");
}
function contains(x: unknown, key: string): boolean {
  if (typeof x === "string") return x.includes(key);
  if (Array.isArray(x)) return x.some(v => contains(v, key));
  return !!x && typeof x === "object" && Object.entries(x).some(([k,v]) => k.includes(key) || contains(v,key));
}
function hash(x: unknown) { return typeof x === "string" && /^[a-f0-9]{64}$/.test(x); }
function id(x: unknown): x is string { return typeof x === "string" && /^[A-Za-z0-9_-]+$/.test(x); }
export interface IdentityRecoveryItem {
  path: string; version: number; updateTime: string; seasonId: string; date: string;
  homeTeamId: string; awayTeamId: string; teamId: string; oldId: string; newId: string;
  name: string; role: string; beforeFingerprint: string; afterFingerprint: string;
}
function replace(r: Obj, oldId: string, newId: string): Obj {
  const d = structuredClone(r);
  for (const k of ["homePresentPlayerIds","awayPresentPlayerIds"]) {
    const a = d[k]; requireTrue(Array.isArray(a) && a.every(x => typeof x === "string"));
    d[k] = a.map(x => x === oldId ? newId : x);
  }
  const p = obj(d.performances);
  const old = obj(p[oldId]);
  requireTrue(old.playerId === oldId && !Object.hasOwn(p,newId));
  delete p[oldId]; p[newId] = {...old, playerId:newId};
  requireTrue(Array.isArray(d.goals));
  d.goals = d.goals.map(x => {
    const g = obj(x);
    return {...g, ...(g.scorerPlayerId === oldId ? {scorerPlayerId:newId}:{}), ...(g.assistPlayerId === oldId ? {assistPlayerId:newId}:{})};
  });
  return d;
}
export function planMatchIdentityRecovery(current: unknown, match: unknown, updateTime: string, item: IdentityRecoveryItem) {
  const c = obj(current), m = obj(match), r = obj(c.data);
  const {oldId,newId,teamId,role} = item;
  const mid = item.path.split("/")[1];
  requireTrue(id(mid) && item.path === "matchReports/"+mid && id(oldId) && id(teamId));
  requireTrue(["championship_2026-27","league-one_2026-27"].includes(item.seasonId));
  requireTrue(["Portiere","Difensore","Attaccante"].includes(role) && typeof item.name === "string" && item.name.trim() === item.name && item.name.length > 0);
  const digest = createHash("sha256").update(JSON.stringify([item.seasonId.replace("_2026-27",""),mid,oldId])).digest("hex");
  requireTrue(newId === ["__ludi_temp_lineup_guest__",teamId,"recovered-"+digest,role,item.name].map(encodeURIComponent).join("|"));
  requireTrue(Number.isSafeInteger(item.version) && item.version >= 1 && item.version < Number.MAX_SAFE_INTEGER && c.version === item.version && updateTime === item.updateTime, "STALE_VERSION");
  requireTrue(c.identityRecovery === undefined && c.status === "published" && c.matchId === mid && r.matchId === mid);
  requireTrue(m.seasonId === item.seasonId && (c.seasonId === undefined || c.seasonId === item.seasonId) && m.date === item.date && m.homeTeamId === item.homeTeamId && m.awayTeamId === item.awayTeamId && m.homeTeamId !== m.awayTeamId);
  requireTrue(["played","finished"].includes(String(m.status)) && ["played","finished"].includes(String(r.status)));
  requireTrue([m.homeTeamId,m.awayTeamId].includes(teamId) && r.mvpPlayerId !== oldId);
  const side = m.homeTeamId === teamId ? "homePresentPlayerIds":"awayPresentPlayerIds";
  const other = side === "homePresentPlayerIds" ? "awayPresentPlayerIds":"homePresentPlayerIds";
  const a = r[side], b = r[other];
  requireTrue(Array.isArray(a) && Array.isArray(b) && a.filter(v=>v===oldId).length === 1 && !b.includes(oldId));
  const p = obj(obj(r.performances)[oldId]);
  requireTrue(p.playerId === oldId && p.teamId === teamId && ["rated","sv"].includes(String(p.status)) && (!p.role || p.role===role) && (role === "Portiere" || typeof p.goalsConceded !== "number"));
  requireTrue(hash(item.beforeFingerprint) && recoveryFingerprint(r) === item.beforeFingerprint,"STALE_REPORT_FINGERPRINT");
  requireTrue(!contains(c,newId));
  const data = replace(r,oldId,newId);
  requireTrue(!contains({...c,data},oldId) && isDeepStrictEqual(replace(data,newId,oldId),r));
  requireTrue(hash(item.afterFingerprint) && recoveryFingerprint(data) === item.afterFingerprint,"STALE_REPORT_FINGERPRINT");
  return {version:item.version+1,data,identityRecovery:{schema:"M06-identity-v1",oldId,newId,beforeVersion:item.version,beforeFingerprint:item.beforeFingerprint,afterFingerprint:item.afterFingerprint}};
}
export function assertRecoveredMatchReferences(current: unknown, next: unknown, expectedVersion: unknown): void {
  if (!current) return;
  const c = obj(current);
  if (c.identityRecovery === undefined) return;
  const marker = obj(c.identityRecovery);
  if (marker.schema !== "M06-identity-v1" || !id(marker.oldId) || typeof marker.newId !== "string" || !hash(marker.beforeFingerprint) || !hash(marker.afterFingerprint) || !Number.isSafeInteger(marker.beforeVersion) || Number(c.version) <= Number(marker.beforeVersion)) throw Error("STALE_REPORT_PLAYER");
  if (expectedVersion !== c.version) throw Error("STALE_VERSION");
  if (contains(next,marker.oldId)) throw Error("STALE_REPORT_PLAYER");
}
