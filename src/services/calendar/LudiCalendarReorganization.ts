import { getCalendarMatchweek, hasCalendarOverride } from "./CalendarPlacement";
import { getHistoricalByeHistory, LUDI_HISTORICAL_BYE_TEAM_ID as BYE } from "./LudiHistoricalByes";

/** C2: pure read-only planning. Existing matches are identified by their stable IDs. */
export type ReorganizationMatch = {
  id: string; matchweek: number; calendarMatchweek?: number; status: string;
  homeTeamId: string | number; awayTeamId: string | number;
  matchType?: string; date: string; time: string; published?: boolean; homeScore?: number; awayScore?: number;
};
export type ReorganizationInput = {
  teamIds: readonly string[];
  withdrawnTeamIds: readonly string[];
  matches: readonly ReorganizationMatch[];
  targetMatchweek: number;
  format?: "single_round_robin" | "double_round_robin";
  firstReturnMatchweek?: number | null;
  includeIncompleteWeeks?: boolean;
};
export type CalendarMove = { matchId: string; toMatchweek: number };
export type NewCalendarFixture = { matchweek: number; homeTeamId: string; awayTeamId: string };
export type ReorganizationPlan = { moves: CalendarMove[]; fixtures: NewCalendarFixture[]; replacedMatchIds: string[] };
type Edge = { id: string; week: number; a: string; b: string; status: string; date: string; time: string; canReplace: boolean; homeScore?: number; awayScore?: number };
type Week = { number: number; fixed: string[]; byeTeam: string | null };
export type ReorganizationModel = {
  target: number; teams: string[]; weeks: Week[]; movable: Edge[];
  lockedWeeks: { matchweek: number; reason: string }[];
  reservedPairs: Map<string, { id: string; home: string; away: string }>;
  oppositePairs: Map<string, { home: string; away: string }>;
  eligibleByes: Set<string>; errors: string[];
  format: "legacy" | "single" | "first" | "return";
  incompleteWeeks: number[];
};
export type ReorganizationSearch = {
  plan: ReorganizationPlan | null; visited: number; truncated: boolean;
  minimumChangesProven: boolean; tieBreakProven: boolean; maxChanges: number;
};
const pair = (a: string, b: string) => JSON.stringify([a, b].sort());
const completed = (status: string) => ["played", "finished", "walkover"].includes(status);
const supported = (status: string) => completed(status) || ["scheduled", "postponed"].includes(status);
const blankPlan = (): ReorganizationPlan => ({ moves: [], fixtures: [], replacedMatchIds: [] });

function availableDirection(model: ReorganizationModel, a: string, b: string, used: ReadonlySet<string>) {
  const key = pair(a,b);
  if (a === b || used.has(key)) return null;
  const opposite = model.oppositePairs.get(key);
  if (model.format === "return" && !opposite) return null;
  return opposite ? { homeTeamId: opposite.away, awayTeamId: opposite.home } : { homeTeamId: a, awayTeamId: b };
}
function reservedAfterReplacements(model: ReorganizationModel, replaced: ReadonlySet<string>) {
  return new Set([...model.reservedPairs].filter(([, m]) => !replaced.has(m.id)).map(([key]) => key));
}

/** Historical byes and withdrawn-team games are fixed; live or incompatible weeks are locked. */
export function prepareReorganization(input: ReorganizationInput): ReorganizationModel {
  const target = input.targetMatchweek;
  const teams = [...new Set(input.teamIds.map(String))].sort();
  const active = new Set(teams);
  const withdrawn = new Set(input.withdrawnTeamIds.map(String));
  const errors: string[] = [];
  if (!Number.isSafeInteger(target) || target < 1 || target > 100) errors.push("Matchweek di destinazione non valida.");
  if (teams.length < 2 || teams.includes(BYE) || teams.some(t => !t || withdrawn.has(t)) || teams.length !== input.teamIds.length)
    errors.push("Elenco squadre attive non valido.");
  const regular = input.matches.filter(m => !m.matchType || m.matchType === "regularSeason");
  // Match IDs must be unique even if the historical list was assembled from multiple sources.
  const ids = new Set<string>();
  for (const m of regular) {
    if (!m.id || ids.has(m.id) || !Number.isSafeInteger(m.matchweek) || m.matchweek < 1)
      errors.push("Identificativi o Matchweek storiche non validi.");
    ids.add(m.id);
  }
  const boundary = input.firstReturnMatchweek;
  const double = input.format === "double_round_robin";
  if (double && (!Number.isSafeInteger(boundary) || Number(boundary) < 2 || Number(boundary) > 100))
    errors.push("Confine tra andata e ritorno non configurato.");
  const round = (week: number) => double && week >= Number(boundary) ? 2 : 1;
  for (const m of regular) {
    if (!hasCalendarOverride(m)) continue;
    if (round(m.matchweek) !== round(getCalendarMatchweek(m))) errors.push(`Spostamento tra gironi non valido: ${m.id}.`);
    if (m.status === "cancelled" || !active.has(String(m.homeTeamId)) || !active.has(String(m.awayTeamId)))
      errors.push(`Spostamento di riposo o gara protetta non valido: ${m.id}.`);
  }
  const targetRound = round(target);
  const format: ReorganizationModel["format"] = double ? (targetRound === 2 ? "return" : "first") : input.format === "single_round_robin" ? "single" : "legacy";
  const reservedPairs = new Map<string, { id: string; home: string; away: string }>();
  const oppositePairs = new Map<string, { home: string; away: string }>();
  for (const m of regular) {
    if (m.status === "cancelled") continue;
    const home = String(m.homeTeamId), away = String(m.awayTeamId);
    // Withdrawal-only/technical fixtures remain fixed and are not candidates.
    if (!active.has(home) || !active.has(away)) continue;
    if (home === away) { errors.push(`Accoppiamento storico non valido: ${m.id}.`); continue; }
    const k = pair(home,away);
    if (round(m.matchweek) === targetRound) {
      if (reservedPairs.has(k)) errors.push(`Accoppiamento storico ripetuto nello stesso girone: ${home} / ${away}.`);
      reservedPairs.set(k, { id: m.id, home, away });
    } else {
      if (oppositePairs.has(k)) errors.push(`Accoppiamento storico ripetuto nell'altro girone: ${home} / ${away}.`);
      oppositePairs.set(k, { home, away });
    }
  }
  for (const [k, match] of reservedPairs) {
    const other = oppositePairs.get(k);
    if (other && other.home !== match.away) errors.push(`Casa/trasferta non invertite tra i gironi: ${match.home} / ${match.away}.`);
  }
  const historic = getHistoricalByeHistory({ matches: regular, activeTeamIds: teams,
    withdrawnTeamIds: input.withdrawnTeamIds, beforeMatchweek: target });
  const targetIsHistorical = regular.some(m => getCalendarMatchweek(m) > target && m.status !== "cancelled");
  const targetHistoricalByes = targetIsHistorical ? getHistoricalByeHistory({ matches: regular,
    activeTeamIds: teams, withdrawnTeamIds: input.withdrawnTeamIds, beforeMatchweek: target + 1 })
    .filter(b => b.matchweek === target) : [];
  const byeCounts = new Map(teams.map(t => [t, 0]));
  for (const b of historic) byeCounts.set(b.teamId, (byeCounts.get(b.teamId) ?? 0) + 1);
  const min = Math.min(...byeCounts.values());
  const eligibleByes = new Set(teams.filter(t => byeCounts.get(t) === min));
  const weeks: Week[] = [];
  const movable: Edge[] = [];
  const lockedWeeks: ReorganizationModel["lockedWeeks"] = [];
  const incompleteWeeks: number[] = [];
  const numbers = [...new Set([...regular.filter(m => getCalendarMatchweek(m) <= target).map(getCalendarMatchweek), target])].sort((a,b) => a-b);
  for (const number of numbers) {
    if (round(number) !== targetRound) { lockedWeeks.push({ matchweek: number, reason: "Altro girone: spostamento tra andata e ritorno vietato." }); continue; }
    const rows = regular.filter(m => getCalendarMatchweek(m) === number);
    const occupied = new Set<string>();
    const fixed = new Set<string>();
    const byes = new Set<string>();
    const explicitByes = new Set<string>();
    const withdrawnParticipants = new Set<string>();
    const edges: Edge[] = [];
    let reason = "";
    function occupy(t: string) {
      if (occupied.has(t)) reason = "Squadra presente più volte nella giornata originaria.";
      occupied.add(t);
    }
    for (const m of rows) {
      const a = String(m.homeTeamId), b = String(m.awayTeamId);
      if (m.status === "cancelled") {
        if (b === BYE && active.has(a)) {
          if (explicitByes.has(a)) reason = "Riposo duplicato.";
          explicitByes.add(a);
          byes.add(a);
        }
        continue;
      }
      if (!supported(m.status)) { reason = "Partita live o stato non gestibile."; continue; }
      if (active.has(a) && active.has(b) && a !== b) {
        occupy(a); occupy(b);
        edges.push({ id: m.id, week: number, a, b, status: m.status, date: m.date, time: m.time,
          homeScore: m.homeScore, awayScore: m.awayScore,
          canReplace: ["scheduled", "postponed"].includes(m.status) && m.published === false && m.homeScore == null && m.awayScore == null });
      } else if ((number < target || (number === target && targetIsHistorical)) && completed(m.status) &&
        ((active.has(a) && withdrawn.has(b)) || (active.has(b) && withdrawn.has(a)))) {
        const t = active.has(a) ? a : b;
        occupy(t); fixed.add(t); byes.add(t); withdrawnParticipants.add(t);
      } else {
        reason = "Partita con squadra non attiva o dati non validi.";
      }
    }
    if (number < target) for (const b of historic) if (b.matchweek === number) byes.add(b.teamId);
    if (number === target && targetIsHistorical) for (const b of targetHistoricalByes) byes.add(b.teamId);
    for (const t of byes) {
      // A withdrawn-team match plus its virtual overlay is one fixed participant, not two.
      if (!withdrawnParticipants.has(t)) occupy(t);
      fixed.add(t);
    }
    if (byes.size > teams.length % 2) reason = "Numero di riposi storico incompatibile con le squadre attive.";
    if ((number < target || (number === target && targetIsHistorical)) && byes.size !== teams.length % 2) reason ||= "Rotazione riposi storica non ricostruibile.";
    if (number < target && occupied.size !== teams.length && !reason) {
      incompleteWeeks.push(number);
      if (!input.includeIncompleteWeeks) reason = "Giornata incompleta: inclusione da autorizzare in anteprima.";
    }
    if (number === target && reason) errors.push(`MW ${number}: ${reason}`);
    if (reason) { lockedWeeks.push({ matchweek: number, reason }); continue; }
    weeks.push({ number, fixed: [...fixed], byeTeam: [...byes][0] ?? null });
    movable.push(...edges);
  }
  movable.sort((a,b) => Number(completed(a.status)) - Number(completed(b.status)) || a.week - b.week || a.id.localeCompare(b.id));
  return { target, teams, weeks, movable, lockedWeeks, reservedPairs, oppositePairs, eligibleByes, format, incompleteWeeks, errors: [...new Set(errors)] };
}

/** Shared validation for manual and assisted drafts; no write, no fixture mutation. */
export function validateReorganization(model: ReorganizationModel, plan: ReorganizationPlan): string[] {
  const errors = [...model.errors];
  const active = new Set(model.teams);
  const occupied = new Map(model.weeks.map(w => [w.number, new Set(w.fixed)]));
  const byes = new Map(model.weeks.map(w => [w.number, w.byeTeam ? 1 : 0]));
  const edges = new Map(model.movable.map(e => [e.id, e]));
  const moved = new Map<string, number>();
  const replaced = new Set<string>();
  for (const id of plan.replacedMatchIds) {
    if (!edges.get(id)?.canReplace || replaced.has(id)) { errors.push(`Sostituzione non consentita: ${id}.`); continue; }
    replaced.add(id);
  }
  for (const m of plan.moves) {
    const edge = edges.get(m.matchId);
    if (!edge || !occupied.has(m.toMatchweek) || edge.week === m.toMatchweek || moved.has(m.matchId) || replaced.has(m.matchId)) {
      errors.push(`Spostamento non valido: ${m.matchId}.`); continue;
    }
    moved.set(m.matchId, m.toMatchweek);
  }
  function occupy(week: number, t: string) {
    const set = occupied.get(week);
    if (!set || !active.has(t)) { errors.push(`MW ${week}: squadra o giornata non valida (${t}).`); return; }
    if (set.has(t)) errors.push(`MW ${week}: squadra presente due volte (${t}).`);
    set.add(t);
  }
  for (const e of model.movable) {
    if (replaced.has(e.id)) continue;
    const w = moved.get(e.id) ?? e.week;
    occupy(w,e.a); occupy(w,e.b);
  }
  const used = reservedAfterReplacements(model, replaced);
  for (const f of plan.fixtures) {
    if (f.awayTeamId === BYE) {
      if (f.matchweek !== model.target || !model.eligibleByes.has(f.homeTeamId))
        errors.push(`MW ${f.matchweek}: nuovo riposo non consentito.`);
      byes.set(f.matchweek, (byes.get(f.matchweek) ?? 0) + 1);
      occupy(f.matchweek, f.homeTeamId);
    } else {
      const key = pair(f.homeTeamId, f.awayTeamId);
      const original = model.reservedPairs.get(key);
      if (original && replaced.has(original.id)) errors.push(`L'accoppiamento ${f.homeTeamId} / ${f.awayTeamId} va spostato, non ricreato.`);
      const direction = availableDirection(model, f.homeTeamId, f.awayTeamId, used);
      if (!direction || direction.homeTeamId !== f.homeTeamId) errors.push(`Accoppiamento o casa/trasferta non consentiti: ${f.homeTeamId} / ${f.awayTeamId}.`);
      used.add(key);
      occupy(f.matchweek,f.homeTeamId); occupy(f.matchweek,f.awayTeamId);
    }
  }
  for (const w of model.weeks) {
    const missing = model.teams.filter(t => !occupied.get(w.number)?.has(t));
    if (missing.length) errors.push(`MW ${w.number}: squadre mancanti: ${missing.join(", ")}.`);
    if (byes.get(w.number) !== model.teams.length % 2) errors.push(`MW ${w.number}: numero di riposi non valido.`);
  }
  if (!occupied.has(model.target)) errors.push("Matchweek di destinazione bloccata.");
  return [...new Set(errors)];
}

/**
 * Enumerate subsets of existing matches in increasing cardinality. For each subset,
 * solve the remaining holes by exact cover: every selected match must be reassigned
 * exactly once or explicitly replaced (only eligible unplayed fixtures). New pairs
 * must be unused in the target leg. Secondary objective: fewer completed matches,
 * fewer replacements, then fewer affected prior weeks.
 * Budget is explicit; never claim an exhaustive optimum when the search stopped early.
 */
export function searchReorganization(model: ReorganizationModel, options: {
  maxMoves?: number; maxNodes?: number; maxMs?: number; allowReplacements?: boolean;
  /** Optional synchronous constraint for candidate plans. Stop is not proof of infeasibility. */
  filterPlan?: (plan: ReorganizationPlan) => "accept" | "reject" | "stop";
} = {}): ReorganizationSearch {
  const maxMoves = Math.max(0, Math.min(model.movable.length, Math.floor(options.maxMoves ?? 5)));
  const maxNodes = options.maxNodes ?? 160_000;
  const deadline = Date.now() + (options.maxMs ?? 900);
  let visited = 0, truncated = false;
  let best: ReorganizationPlan | null = null;
  let bestScore: [number, number, number] = [Infinity, Infinity, Infinity];
  let minimumChangesProven = false, tieBreakProven = false;
  const result = () => ({ plan: best, visited, truncated, minimumChangesProven, tieBreakProven, maxChanges: maxMoves });
  if (model.errors.length || !model.weeks.some(w => w.number === model.target)) return result();
  const weeks = model.weeks.map(w => w.number);
  const target = model.target;
  const initial = new Map(model.weeks.map(w => [w.number, new Set(w.fixed)]));
  for (const e of model.movable) { initial.get(e.week)!.add(e.a); initial.get(e.week)!.add(e.b); }
  const hasTargetBye = !!model.weeks.find(w => w.number === target)?.byeTeam;
  const needTargetBye = model.teams.length % 2 === 1 && !hasTargetBye;
  function tick() {
    if (++visited > maxNodes || Date.now() >= deadline) { truncated = true; return false; }
    return true;
  }
  function accept(plan: ReorganizationPlan, selected: Edge[]) {
    if (validateReorganization(model, plan).length) return;
    const touched = new Set([...selected.map(e => e.week), ...plan.moves.map(m => m.toMatchweek), ...plan.fixtures.map(f => f.matchweek)].filter(w => w !== target));
    const score: [number, number, number] = [selected.filter(e => completed(e.status)).length, plan.replacedMatchIds.length, touched.size];
    if (!best || score[0] < bestScore[0] || (score[0] === bestScore[0] && (score[1] < bestScore[1] || (score[1] === bestScore[1] && score[2] < bestScore[2])))) {
      const decision = options.filterPlan?.(plan) ?? "accept";
      if (decision === "stop") { truncated = true; return; }
      if (decision === "reject") return;
      best = { moves: plan.moves.map(m => ({...m})), fixtures: plan.fixtures.map(f => ({...f})), replacedMatchIds: [...plan.replacedMatchIds] };
      bestScore = score;
    }
  }
  const degreeCache = new Map<string, boolean>();
  // Necessary global-degree test: moving existing fixtures cannot change the total
  // number of opponents that each team still needs. Prune impossible replacement sets.
  function degreesFeasible(removed: Edge[]) {
    const key = JSON.stringify(removed.map(e => e.id).sort());
    if (degreeCache.has(key)) return degreeCache.get(key)!;
    const degree = new Map(model.teams.map(t => [t, weeks.filter(w => !initial.get(w)!.has(t)).length]));
    for (const e of removed) { degree.set(e.a, degree.get(e.a)! + 1); degree.set(e.b, degree.get(e.b)! + 1); }
    const used = reservedAfterReplacements(model, new Set(removed.map(e => e.id)));
    function matchDegrees(): boolean {
      if (!tick()) return false;
      const remaining = model.teams.filter(t => degree.get(t)! > 0);
      if (!remaining.length) return true;
      const choices = remaining.map(t => ({t, partners: remaining.filter(o => o !== t && availableDirection(model,t,o,used) !== null)}));
      choices.sort((a,b) => (a.partners.length - degree.get(a.t)!) - (b.partners.length - degree.get(b.t)!));
      const {t,partners} = choices[0];
      const need = degree.get(t)!;
      if (partners.length < need) return false;
      function choose(start: number, left: number): boolean {
        if (!tick()) return false;
        if (!left) { degree.set(t,0); const ok = matchDegrees(); degree.set(t,need); return ok; }
        for (let i=start;i<=partners.length-left;i++) {
          if (truncated) return false;
          const other=partners[i];
          if (degree.get(other)! <= 0) continue;
          degree.set(other,degree.get(other)!-1);
          const ok=choose(i+1,left-1);
          degree.set(other,degree.get(other)!+1);
          if (ok) return true;
        }
        return false;
      }
      return choose(0,need);
    }
    let feasible = false;
    if (!needTargetBye) feasible = matchDegrees();
    else for (const t of model.eligibleByes) {
      if (degree.get(t)! <= 0 || truncated) continue;
      degree.set(t,degree.get(t)!-1);
      feasible = matchDegrees();
      degree.set(t,degree.get(t)!+1);
      if (feasible) break;
    }
    if (!truncated) degreeCache.set(key,feasible);
    return feasible;
  }
  function solve(selected: Edge[], removed: Edge[]) {
    if (!tick() || selected.filter(e => completed(e.status)).length > bestScore[0] || !degreesFeasible(removed)) return;
    const occupied = new Map([...initial].map(([w, ts]) => [w, new Set(ts)]));
    for (const e of selected) { occupied.get(e.week)!.delete(e.a); occupied.get(e.week)!.delete(e.b); }
    const replaced = new Set(removed.map(e => e.id));
    const used = reservedAfterReplacements(model,replaced);
    const pending = new Set(selected.filter(e => !replaced.has(e.id)));
    const plan = blankPlan();
    plan.replacedMatchIds = [...replaced];
    let newBye = false;
    type Choice = { edge?: Edge; other?: string; bye?: boolean };
    function fill() {
      if (!tick()) return;
      for (const e of pending) {
        if (!weeks.some(w => w !== e.week && !occupied.get(w)!.has(e.a) && !occupied.get(w)!.has(e.b))) return;
      }
      let hole: { week: number; team: string; choices: Choice[] } | null = null;
      for (const week of weeks) {
        const set = occupied.get(week)!;
        for (const team of model.teams) {
          if (set.has(team)) continue;
          const choices: Choice[] = [];
          for (const edge of pending) {
            if (edge.week === week) continue;
            const other = edge.a === team ? edge.b : edge.b === team ? edge.a : null;
            if (other !== null && !set.has(other)) choices.push({ edge, other });
          }
          for (const other of model.teams) {
            if (other !== team && !set.has(other) && !model.reservedPairs.has(pair(team,other)) && availableDirection(model,team,other,used)) choices.push({ other });
          }
          if (week === target && needTargetBye && !newBye && model.eligibleByes.has(team)) choices.push({ bye: true });
          if (!choices.length) return;
          if (!hole || choices.length < hole.choices.length) hole = { week, team, choices };
        }
      }
      if (!hole) {
        if (!pending.size && (!needTargetBye || newBye)) accept(plan, selected);
        return;
      }
      const {week, team, choices} = hole;
      const set = occupied.get(week)!;
      for (const choice of choices) {
        if (truncated) return;
        set.add(team);
        if (choice.bye) {
          newBye = true;
          plan.fixtures.push({ matchweek: week, homeTeamId: team, awayTeamId: BYE });
          fill(); plan.fixtures.pop(); newBye = false;
        } else {
          const other = choice.other!;
          set.add(other);
          if (choice.edge) {
            pending.delete(choice.edge);
            plan.moves.push({ matchId: choice.edge.id, toMatchweek: week });
            fill(); plan.moves.pop(); pending.add(choice.edge);
          } else {
            const key = pair(team,other);
            const direction = availableDirection(model, team, other, used)!;
            used.add(key);
            plan.fixtures.push({ matchweek: week, ...direction });
            fill(); plan.fixtures.pop(); used.delete(key);
          }
          set.delete(other);
        }
        set.delete(team);
      }
    }
    fill();
  }
  const selected: Edge[] = [];
  function subsets(start: number, left: number) {
    if (!tick()) return;
    if (!left) {
      const eligible = options.allowReplacements === false ? [] : selected.filter(e => e.canReplace);
      const removed: Edge[] = [];
      function chooseReplacements(i: number) {
        if (!tick()) return;
        if (i === eligible.length) { solve(selected,removed); return; }
        chooseReplacements(i+1);
        if (!truncated) { removed.push(eligible[i]); chooseReplacements(i+1); removed.pop(); }
      }
      chooseReplacements(0); return;
    }
    for (let i = start; i <= model.movable.length - left; i++) {
      if (truncated) return;
      selected.push(model.movable[i]); subsets(i+1,left-1); selected.pop();
    }
  }
  // If no eligible unpublished fixture can be recomposed, impossibility of the
  // global degree condition also rules out all permutations of existing matches.
  if ((options.allowReplacements === false || !model.movable.some(e => e.canReplace)) && !degreesFeasible([])) return result();
  for (let depth = 0; depth <= maxMoves; depth++) {
    subsets(0,depth);
    if (best) { minimumChangesProven = true; tieBreakProven = !truncated; break; }
    if (truncated) break;
  }
  // No result under a movement cap does not prove that the entire problem is impossible.
  if (!best && maxMoves < model.movable.length) truncated = true;
  return result();
}
