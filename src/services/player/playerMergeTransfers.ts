type RecordData = Record<string, unknown>;
type Entry = { id: string; data: RecordData };
const id = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,180}$/.test(v);
const date = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  !Number.isNaN(Date.parse(v+"T12:00:00Z")) && new Date(v+"T12:00:00Z").toISOString().slice(0,10) === v;
function check(ok: unknown, detail: string): asserts ok {
  if (!ok) throw new Error("Cronologia trasferimenti non coerente: " + detail);
}
// Only the explicitly known schema is migrated. Unknown or orphan records fail closed.
export function validateMergeTransfers(rosters: Entry[], docs: Entry[], source: string, competition: string): Set<string> {
  const approved = new Set<string>();
  const rosterIds = new Set(rosters.map(x => x.id));
  for (const {id: rosterId, data:r} of rosters) {
    const history = r.transferHistory === undefined ? [] : r.transferHistory;
    check(Array.isArray(history), rosterId);
    if (!history.length) {
      check(r.initialTeamId === undefined || r.initialTeamId === r.teamId, rosterId);
      continue;
    }
    check(id(r.initialTeamId) && id(r.teamId) && id(r.seasonId), rosterId);
    let lastTeam = r.initialTeamId, lastDate = "";
    for (const item of history) {
      check(item && typeof item === "object" && !Array.isArray(item), rosterId);
      const t = item as RecordData;
      check(id(t.id) && !approved.has(t.id), rosterId);
      check(t.playerId === source && t.seasonId === r.seasonId && t.competitionId === competition, t.id);
      check(id(t.toTeamId) && t.fromTeamId === lastTeam && t.toTeamId !== lastTeam && date(t.effectiveDate) && t.effectiveDate > lastDate, t.id);
      const matches = docs.filter(d => d.id === t.id);
      check(matches.length === 1, t.id);
      const d = matches[0].data;
      check(d.seasonPlayerId === rosterId, t.id);
      for (const field of ["id","playerId","seasonId","competitionId","fromTeamId","toTeamId","effectiveDate"])
        check(d[field] === t[field], t.id + " / " + field);
      approved.add(t.id);
      lastTeam = t.toTeamId; lastDate = t.effectiveDate;
    }
    check(lastTeam === r.teamId, rosterId);
  }
  for (const d of docs) {
    if (d.data.playerId === source || rosterIds.has(String(d.data.seasonPlayerId)))
      check(approved.has(d.id), d.id + " / documento non abbinato");
  }
  return approved;
}
