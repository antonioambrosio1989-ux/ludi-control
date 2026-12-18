/** E2: read-only evidence. No result from this module authorizes a deletion. */
export const MAX_CLEANUP_APPEARANCES = 5;
export type AuditRow = { id: string; data: Record<string, unknown> };
export type AuditInventory = Record<string, AuditRow[]>;
type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => !!v && typeof v === "object" && !Array.isArray(v) ? v as Obj : {};
const arr = (v: unknown): unknown[] => Array.isArray(v) ? v : [];
const id = (v: unknown): string => typeof v === "string" || typeof v === "number" ? String(v).trim() : "";
const text = (v: unknown) => typeof v === "string" ? v.trim() : "";
const num = (v: unknown): number | null => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;
const normalizedName = (v: string) => v.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim().replace(/\s+/g, " ");
const completed = new Set(["played", "finished"]);
const notPlayed = new Set(["scheduled", "live", "postponed", "cancelled", "walkover"]);

export const E2_COLLECTIONS = [
  "players", "playerPrivateProfiles", "seasons", "teams", "seasonPlayers", "finalStagePlayers",
  "matches", "finalStageMatches", "matchReports", "finalStageMatchReports", "matchReportDrafts",
  "historicalPlayerSeasonStats", "hallOfFame", "hallOfChampions", "matchweekAwards", "mvps",
  "bestOfTheMonth", "disciplinaryRecords", "disciplinarySuspensions", "seasonTransfers",
  "seasonPlayerKeys", "playerIdentityKeys", "playerMergeTombstones", "matchLineups", "lineupRequests", "lineupAdminEdits",
  "lineupRosterSuggestions", "gamesVotingPolls", "gamesBuildXiSubmissions", "fantasyPlayers",
  "fantasyPlayerScores", "fantasyTeams", "fantasyFormations", "officialCommunications",
  "finalStageOfficialCommunications", "matchPolls", "gamesQuizQuestions", "ludiStudioGeneratedAssets",
] as const;
export type CleanupMatch = {
  phase: "regularSeason" | "finalStage"; matchId: string; seasonId: string;
  seasonName: string; homeTeam: string; awayTeam: string; date: string;
  status: string; goals: number; assists: number; yellowCards: number; redCards: number;
  mvp: boolean; vote: number | null;
};
type Basis = {
  reasons: Set<string>; review: Set<string>; refs: Map<string, Set<string>>;
  matches: Map<string, CleanupMatch>; historical: Map<string, { count: number; goals: number; assists: number }>;
  memberships: { phase: string; seasonId: string; seasonName: string; teamId: string; teamName: string; status: string }[];
};
const blank = (): Basis => ({reasons: new Set(), review: new Set(), refs: new Map(), matches: new Map(), historical: new Map(), memberships: []});
function ref(b: Basis, collection: string, key: string) {
  const values = b.refs.get(collection) ?? new Set<string>();
  values.add(key); b.refs.set(collection, values);
}
function visitIds(v: unknown, known: ReadonlySet<string>, out: Set<string>, depth = 0) {
  if (depth > 100) throw new Error("AUDIT_DEPTH_LIMIT");
  if (typeof v === "string" || typeof v === "number") {
    const key = id(v); if (known.has(key)) out.add(key);
  } else if (Array.isArray(v)) {
    for (const child of v) visitIds(child, known, out, depth + 1);
  } else if (v && typeof v === "object" && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null)) {
    for (const [k, child] of Object.entries(v)) {
      if (known.has(k)) out.add(k);
      visitIds(child, known, out, depth + 1);
    }
  }
}
function idsIn(v: unknown, known: ReadonlySet<string>) {
  const result = new Set<string>(); visitIds(v, known, result); return result;
}
const rowIndex = (rows: AuditRow[]) => new Map(rows.map(r => [r.id, r.data]));

/** All-time scorer order matches the existing service: goals, appearances, surname, first name. */
function historicalTop20(profiles: AuditRow[], historical: AuditRow[]): Set<string> {
  const totals = new Map<string, {goals: number; appearances: number}>();
  const byId = rowIndex(profiles);
  for (const {data} of historical) {
    const p = id(data.playerId), competition = id(data.competitionId);
    if (!p || !competition || id(byId.get(p)?.competitionId) !== competition) continue;
    const goal = num(data.goals), appearances = num(data.appearances);
    if (goal === null || appearances === null) continue;
    const total = totals.get(p) ?? {goals: 0, appearances: 0};
    total.goals += goal; total.appearances += appearances; totals.set(p, total);
  }
  const groups = new Map<string, {id: string; goals: number; appearances: number; first: string; last: string}[]>();
  for (const p of profiles) {
    const total = totals.get(p.id);
    if (!total || total.goals <= 0) continue;
    const competition = id(p.data.competitionId), rows = groups.get(competition) ?? [];
    rows.push({id: p.id, ...total, first: text(p.data.firstName), last: text(p.data.lastName)});
    groups.set(competition, rows);
  }
  const result = new Set<string>();
  for (const rows of groups.values()) {
    rows.sort((a,b) => b.goals-a.goals || a.appearances-b.appearances || a.last.localeCompare(b.last,"it") || a.first.localeCompare(b.first,"it"));
    for (const p of rows.slice(0,20)) result.add(p.id);
    // Exact ties at cutoff: protect both instead of relying on query ordering.
    const cutoff = rows[19];
    if (cutoff) for (const p of rows.slice(20)) {
      if (p.goals === cutoff.goals && p.appearances === cutoff.appearances &&
          p.last.localeCompare(cutoff.last,"it") === 0 && p.first.localeCompare(cutoff.first,"it") === 0) result.add(p.id);
    }
  }
  return result;
}

export function buildPlayerCleanupAudit(inventory: AuditInventory, competitionId: string) {
  for (const collection of E2_COLLECTIONS) if (!Array.isArray(inventory[collection])) throw new Error("AUDIT_COLLECTION_MISSING:" + collection);
  if (!Array.isArray(inventory.reportVersions)) throw new Error("AUDIT_COLLECTION_MISSING:reportVersions");
  const profiles = inventory.players;
  const selected = profiles.filter(p => id(p.data.competitionId) === competitionId);
  const bases = new Map(selected.map(p => [p.id, blank()]));
  const selectedIds = new Set(bases.keys());
  const seasons = rowIndex(inventory.seasons), teams = rowIndex(inventory.teams), privateProfiles = rowIndex(inventory.playerPrivateProfiles);
  const seasonName = (s: string) => text(seasons.get(s)?.name) || s;
  const teamName = (t: string) => text(teams.get(t)?.aliasName) || text(teams.get(t)?.name) || t;

  for (const collection of ["seasonPlayers", "finalStagePlayers"]) {
    for (const row of inventory[collection]) {
      const d = row.data, b = bases.get(id(d.playerId)); if (!b) continue;
      ref(b, collection, row.id);
      const sid = id(d.seasonId), tid = id(d.teamId), s = seasons.get(sid);
      const status = text(d.status);
      b.memberships.push({phase: collection === "seasonPlayers" ? "regularSeason" : "finalStage",
        seasonId: sid, seasonName: seasonName(sid), teamId: tid, teamName: teamName(tid),
        status: collection === "finalStagePlayers" ? "roster" : status});
      if (!s || !["draft","active","completed"].includes(text(s.status)) || !tid) {
        b.review.add("ROSA_O_STAGIONE_NON_VERIFICABILE"); continue;
      }
      if (s.status !== "completed") {
        if (collection === "seasonPlayers" && status === "active") b.reasons.add("ROSA_ATTIVA");
        if (collection === "seasonPlayers" && !["active","inactive","withdrawn","transferred"].includes(status)) b.review.add("STATO_ROSA_NON_VERIFICABILE");
        if (collection === "finalStagePlayers" && s.finalStageClosed !== true) b.reasons.add("ROSA_FASI_FINALI");
      }
    }
  }

  for (const phase of ["regularSeason", "finalStage"] as const) {
    const collection = phase === "regularSeason" ? "matchReports" : "finalStageMatchReports";
    const matches = rowIndex(inventory[phase === "regularSeason" ? "matches" : "finalStageMatches"]);
    const seen = new Map<string, Set<string>>();
    for (const row of inventory[collection]) {
      const outer = row.data, d = obj(outer.data), mid = id(outer.matchId) || id(d.matchId);
      const touched = idsIn(d, selectedIds);
      const key = phase + ":" + mid;
      const prior = seen.get(key);
      if (prior) {
        for (const pid of new Set([...prior,...touched])) bases.get(pid)?.review.add("TABELLINO_DUPLICATO");
      } else seen.set(key, touched);
      const m = matches.get(mid), sid = id(outer.seasonId) || id(m?.seasonId);
      for (const pid of touched) {
        const b = bases.get(pid)!; ref(b, collection, row.id);
        if (outer.status !== "published") { b.review.add("TABELLINO_NON_PUBBLICATO"); continue; }
        if (id(d.mvpPlayerId) === pid) b.reasons.add("MVP_PARTITA");
        const status = text(d.status);
        if (notPlayed.has(status)) continue;
        if (!completed.has(status)) { b.review.add("STATO_TABELLINO_NON_VERIFICABILE"); continue; }
        const present = [...arr(d.homePresentPlayerIds), ...arr(d.awayPresentPlayerIds)].some(v => id(v) === pid);
        const performances = Object.entries(obj(d.performances)).filter(([k,p]) => id(obj(p).playerId) === pid || k === pid);
        const performance = obj(performances[0]?.[1]);
        const goals = arr(d.goals).map(obj);
        const scorer = goals.filter(g => id(g.scorerPlayerId) === pid);
        const assists = goals.filter(g => id(g.assistPlayerId) === pid && g.type !== "ownGoal");
        const evidence = present || performances.some(([,p]) => ["rated","sv"].includes(text(obj(p).status))) || scorer.length > 0 || assists.length > 0;
        if (!evidence) { b.review.add("RIFERIMENTO_TABELLINO_SENZA_PRESENZA_CERTA"); continue; }
        if (!mid || !sid || !m || (id(m.seasonId) && id(m.seasonId) !== sid) || !seasons.has(sid)) b.review.add("PARTITA_O_STAGIONE_NON_VERIFICABILE");
        const matchKey = mid ? key : phase + ":unknown:" + row.id;
        if (b.matches.has(matchKey)) continue;
        b.matches.set(matchKey, {phase, matchId: mid || row.id, seasonId: sid, seasonName: seasonName(sid),
          homeTeam: teamName(id(m?.homeTeamId)), awayTeam: teamName(id(m?.awayTeamId)), date: text(m?.date), status,
          goals: Math.max(scorer.filter(g => g.type !== "ownGoal").length, num(performance.goals) ?? 0),
          assists: Math.max(assists.length, num(performance.assists) ?? 0),
          yellowCards: num(performance.yellowCards) ?? 0, redCards: num(performance.redCards) ?? 0,
          mvp: id(d.mvpPlayerId) === pid,
          vote: typeof performance.vote === "number" && Number.isFinite(performance.vote) ? performance.vote : null});
      }
    }
  }

  const top20 = historicalTop20(profiles, inventory.historicalPlayerSeasonStats);
  for (const row of inventory.historicalPlayerSeasonStats) {
    const d = row.data, pid = id(d.playerId), b = bases.get(pid); if (!b) continue;
    ref(b, "historicalPlayerSeasonStats", row.id);
    b.review.add("ARCHIVIO_STORICO_DA_VERIFICARE");
    const sid = id(d.seasonId), count = num(d.appearances);
    if (!sid || count === null || !seasons.has(sid) || id(d.competitionId) !== competitionId) {
      b.review.add("ARCHIVIO_STORICO_NON_VERIFICABILE"); continue;
    }
    const previous = b.historical.get(sid);
    if (previous) b.review.add("ARCHIVIO_STORICO_DUPLICATO");
    b.historical.set(sid, {count: Math.max(previous?.count ?? 0, count),
      goals: Math.max(previous?.goals ?? 0, num(d.goals) ?? 0), assists: Math.max(previous?.assists ?? 0, num(d.assists) ?? 0)});
  }

  for (const p of selected) {
    const b = bases.get(p.id)!;
    if (top20.has(p.id)) b.reasons.add("CLASSIFICA_STORICA_TOP20");
    if (arr(p.data.achievements).length) b.reasons.add("RICONOSCIMENTI_PROFILO");
    if (arr(p.data.historicalImportSources).some(v => !b.historical.has(id(obj(v).seasonId)))) b.review.add("IMPORT_STORICO_SENZA_TOTALI");
    if (p.data.archived === true || p.data.archivedAt != null) b.reasons.add("GIA_ARCHIVIATO");
  }

  for (const row of inventory.hallOfFame) {
    const d = row.data, pid = id(d.playerId);
    if (pid && bases.has(pid)) {
      const b = bases.get(pid)!; ref(b,"hallOfFame",row.id); b.reasons.add("HALL_OF_FAME");
    } else if (!pid && d.winnerType === "player") {
      const name = normalizedName(text(d.winnerName));
      for (const p of selected) {
        if (d.competitionId && id(d.competitionId) !== competitionId) continue;
        const names = [text(p.data.firstName)+" "+text(p.data.lastName),text(p.data.lastName)+" "+text(p.data.firstName)].map(normalizedName);
        if (name && names.includes(name)) { const b = bases.get(p.id)!; ref(b,"hallOfFame",row.id); b.review.add("PREMIO_STORICO_SENZA_ID"); }
      }
    }
  }
  for (const row of inventory.matchweekAwards) {
    const d = row.data;
    const confirmed = [d.confirmedMvpPlayerId,d.confirmedMvpPlayer,d.confirmedLineup,d.confirmedTeamOfWeekPlayers,d.goalOfTheWeek];
    for (const pid of idsIn(confirmed, selectedIds)) {
      const b = bases.get(pid)!; ref(b,"matchweekAwards",row.id); b.reasons.add("PREMIO_MATCHWEEK");
    }
  }
  for (const collection of ["mvps","hallOfChampions","bestOfTheMonth"]) {
    for (const row of inventory[collection]) for (const pid of idsIn(row.data, selectedIds)) {
      const b = bases.get(pid)!; ref(b, collection, row.id); b.reasons.add("RICONOSCIMENTO_STORICO:" + collection);
    }
  }
  for (const row of inventory.reportVersions) {
    const d = obj(row.data.data);
    for (const pid of idsIn(d,selectedIds)) {
      const b = bases.get(pid)!; ref(b,"reportVersions",row.id);
      if (id(d.mvpPlayerId) === pid) b.review.add("MVP_IN_VERSIONE_STORICA");
      const phase = row.id.startsWith("finalStageMatchReports/") ? "finalStage" : "regularSeason";
      const mid = id(row.data.matchId) || id(d.matchId) || row.id.split("/")[1];
      if (!b.matches.has(phase + ":" + mid)) b.review.add("RIFERIMENTO_SOLO_IN_VERSIONE_STORICA");
    }
  }
  for (const collection of ["matchReportDrafts","disciplinaryRecords","disciplinarySuspensions","seasonTransfers",
    "seasonPlayerKeys","playerIdentityKeys","playerMergeTombstones","matchLineups","lineupRequests","lineupAdminEdits","lineupRosterSuggestions",
    "gamesVotingPolls","gamesBuildXiSubmissions","fantasyPlayers","fantasyPlayerScores","fantasyTeams","fantasyFormations",
    "officialCommunications","finalStageOfficialCommunications","matchPolls","gamesQuizQuestions","ludiStudioGeneratedAssets"]) {
    for (const row of inventory[collection]) {
      const found = idsIn(row.data,selectedIds);
      if (selectedIds.has(row.id)) found.add(row.id);
      for (const pid of found) {
        const b = bases.get(pid)!; ref(b,collection,row.id);
        if (collection === "gamesVotingPolls" && idsIn([row.data.winners,row.data.winnerPlayerId,row.data.winnerCandidateIds],selectedIds).has(pid)) b.reasons.add("PREMIO_VOTAZIONE");
        if (collection === "playerMergeTombstones") b.reasons.add("IDENTITA_GIA_PROTETTA");
        if (["matchReportDrafts","gamesVotingPolls","gamesBuildXiSubmissions","fantasyPlayers","fantasyTeams","fantasyFormations","matchPolls","gamesQuizQuestions"].includes(collection)) b.review.add("RIFERIMENTI_OPERATIVI:" + collection);
        if (collection === "disciplinarySuspensions" && (num(row.data.remainingMatches) ?? 1) > 0) b.review.add("SQUALIFICA_DA_VERIFICARE");
      }
    }
  }

  const entries = selected.map(p => {
    const b = bases.get(p.id)!;
    const perSeason = new Map<string, number>();
    const matches = [...b.matches.values()].sort((a,b) => a.date.localeCompare(b.date) || a.matchId.localeCompare(b.matchId));
    for (const m of matches) perSeason.set(m.seasonId,(perSeason.get(m.seasonId) ?? 0)+1);
    let knownAppearances = 0, upperAppearances = 0;
    for (const sid of new Set([...perSeason.keys(),...b.historical.keys()])) {
      const live = perSeason.get(sid) ?? 0, historical = b.historical.get(sid)?.count ?? 0;
      knownAppearances += Math.max(live,historical);
      upperAppearances += live + historical;
      if (live > 0 && historical > 0) b.review.add("SOVRAPPOSIZIONE_ARCHIVIO_TABELLINI");
    }
    if (knownAppearances > MAX_CLEANUP_APPEARANCES) b.reasons.add("OLTRE_CINQUE_PRESENZE");
    if (upperAppearances > MAX_CLEANUP_APPEARANCES && knownAppearances <= MAX_CLEANUP_APPEARANCES) b.review.add("SOGLIA_NON_CERTIFICABILE");
    const referenceCounts = Object.fromEntries([...b.refs.entries()].map(([key,value]) => [key,value.size]));
    const references = [...b.refs.entries()].flatMap(([collection,keys]) => [...keys].map(key => ({collection,id:key})));
    const category = b.reasons.size ? "protected" : b.review.size ? "review" : "candidate";
    return {playerId: p.id, firstName: text(p.data.firstName), lastName: text(p.data.lastName),
      birthYear: num(privateProfiles.get(p.id)?.birthYear), photoUrl: text(p.data.photoUrl) || null,
      category, eligibleForReview: category === "candidate", canDelete: false as const,
      knownAppearances, upperAppearances, publishedReportAppearances: matches.length,
      importedAppearances: [...b.historical.values()].reduce((sum,h) => sum+h.count,0),
      goalsFromReports: matches.reduce((sum,m)=>sum+m.goals,0), assistsFromReports: matches.reduce((sum,m)=>sum+m.assists,0),
      memberships: b.memberships, matches, historical: [...b.historical].map(([seasonId,stats]) => ({seasonId,seasonName:seasonName(seasonId),...stats})),
      referenceCounts, references, reasons: [...b.reasons].sort(), reviewReasons: [...b.review].sort()};
  }).sort((a,b) => a.knownAppearances-b.knownAppearances || a.lastName.localeCompare(b.lastName,"it") || a.firstName.localeCompare(b.firstName,"it"));
  return {competitionId, maxAppearances: MAX_CLEANUP_APPEARANCES, diagnosticOnly: true as const, deletionAuthorized: false as const,
    counts: {total:entries.length,candidate:entries.filter(e=>e.category==="candidate").length,protected:entries.filter(e=>e.category==="protected").length,review:entries.filter(e=>e.category==="review").length},
    entries};
}
