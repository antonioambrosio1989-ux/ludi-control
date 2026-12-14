import { prepareReorganization, searchReorganization, type ReorganizationPlan, type ReorganizationSearch } from "../../services/calendar/LudiCalendarReorganization";
import { calendarValidationBaseline, type CalendarValidationCommand } from "../../services/calendar/CalendarReorganizationValidation";
import { assistedResult, type CalendarAssistedSearchCommand, type CalendarAssistedSearchResult } from "../../services/calendar/CalendarAssistedSearch";
import { buildAuthoritativeCalendarInput, CalendarValidationBlocked } from "./CalendarReorganizationValidator";
import { CalendarSportingCandidateRejected, CalendarSportingSearchLimited, projectSportingCalendar, validateProtectedCalendar, type ProtectedCalendarSnapshot } from "./CalendarSportingProtection";
import { MAX_APPLY_CHANGES } from "./CalendarReorganizationApply";

type ReferenceMap = Readonly<Record<string, readonly string[]>>;
const own = (map: ReferenceMap, id: string) => Object.prototype.hasOwnProperty.call(map, id);
const planSize = (plan: ReorganizationPlan) => plan.moves.length + plan.fixtures.length + plan.replacedMatchIds.length;
const MAX_REFERENCE_IDS = 25;

/**
 * All reads must refer to one read-only transaction. Candidate filtering uses the common sporting
 * snapshot; replacement references not yet checked are only provisionally empty during that
 * filter. A candidate is NEVER returned until every replacement reference is actually read and
 * the complete existing server validator approves it. Referenced replacements are excluded and
 * the search restarts in increasing cardinality. Missing evidence is a global error, not a rejection.
 */
export async function searchSportingReorganization(snapshot: ProtectedCalendarSnapshot, command: CalendarAssistedSearchCommand,
  readReferences: (ids: readonly string[]) => Promise<ReferenceMap>): Promise<CalendarAssistedSearchResult> {
  const input = buildAuthoritativeCalendarInput(snapshot, command);
  if (calendarValidationBaseline(input) !== command.baseline) return assistedResult("stale", ["Il calendario è cambiato. Chiudi e riapri la riorganizzazione."]);
  const model = prepareReorganization(input);
  if (model.errors.length || !model.weeks.some(w => w.number === model.target)) return assistedResult("blocked", model.errors.length ? model.errors : ["Matchweek di destinazione bloccata."]);
  const evidence = snapshot.sporting;
  if (!evidence || !evidence.replacementReferences) throw new CalendarValidationBlocked("Protezione sportiva non disponibile: verifica incompleta.");
  const refs: Record<string, readonly string[]> = Object.create(null);
  // Actual verified reference results may already exist in the supplied snapshot.
  for (const [id, values] of Object.entries(evidence.replacementReferences)) refs[id] = values;
  const raw = new Map(snapshot.matches.map(row => [row.id, row.data]));
  const budget = command.deep ? { moves: 8, nodes: 600_000, candidates: 512, ms: 9000, wall: 25_000 } : { moves: 5, nodes: 160_000, candidates: 128, ms: 3500, wall: 12_000 };
  const deadline = Date.now() + budget.wall;
  let computeLeft = budget.ms, visited = 0, examined = 0, rejected = 0, referenceReads = 0;
  const reasons = new Set<string>();
  const note = (message: string) => { if (reasons.size < 5) reasons.add(message); };
  const bounded = (search?: ReorganizationSearch) => assistedResult("none", ["Ricerca interrotta dal limite di sicurezza; potrebbero esistere altre combinazioni.", ...reasons], rejected,
    { plan: null, visited, truncated: true, minimumChangesProven: false, tieBreakProven: false, maxChanges: search?.maxChanges ?? Math.min(budget.moves, model.movable.length) });
  const baseCommand = (plan: ReorganizationPlan): CalendarValidationCommand => ({ seasonId: command.seasonId, targetMatchweek: command.targetMatchweek, includeIncompleteWeeks: command.includeIncompleteWeeks, baseline: command.baseline, plan });
  // Ensure that the common evidence is coherent even if the structural engine finds no candidate.
  projectSportingCalendar(snapshot, baseCommand({ moves: [], fixtures: [], replacedMatchIds: [] }));
  for (;;) {
    if (visited >= budget.nodes || examined >= budget.candidates || computeLeft <= 0 || Date.now() >= deadline) return bounded();
    const searchModel = { ...model, movable: model.movable.map(edge => ({ ...edge, canReplace: edge.canReplace && raw.get(edge.id)?.published === false && !(own(refs,edge.id) && refs[edge.id].length) })) };
    const started = Date.now();
    const search = searchReorganization(searchModel, { allowReplacements: command.allowReplacements, maxMoves: budget.moves, maxNodes: budget.nodes - visited,
      maxMs: Math.max(1, Math.min(computeLeft, deadline - started)), filterPlan(plan) {
        if (++examined > budget.candidates || Date.now() >= deadline) return "stop";
        if (planSize(plan) > MAX_APPLY_CHANGES) { rejected++; note("La proposta supera il limite di modifiche della transazione."); return "reject"; }
        const provisional: Record<string, readonly string[]> = Object.assign(Object.create(null), refs);
        for (const id of plan.replacedMatchIds) if (!own(provisional,id)) provisional[id] = [];
        try {
          projectSportingCalendar({ ...snapshot, sporting: { ...evidence, replacementReferences: provisional } }, baseCommand(plan));
          return "accept";
        } catch (error) {
          if (error instanceof CalendarSportingSearchLimited) { note(error.message); return "stop"; }
          if (error instanceof CalendarSportingCandidateRejected) { rejected++; note(error.message); return "reject"; }
          throw error;
        }
      } });
    computeLeft -= Math.max(1, Date.now() - started);
    visited += search.visited;
    const result = { ...search, visited, minimumChangesProven: search.minimumChangesProven && !search.truncated, tieBreakProven: search.tieBreakProven && !search.truncated };
    if (!search.plan) return search.truncated ? bounded(search) : assistedResult("none", ["Nessuna combinazione ammissibile nel perimetro esaminato.", ...reasons], rejected, result);
    const plan = search.plan;
    if (!planSize(plan)) return assistedResult("complete", ["La composizione delle giornate selezionate è già completa; non sono necessarie modifiche."], rejected);
    const missing = plan.replacedMatchIds.filter(id => !own(refs,id));
    if (missing.length) {
      if (referenceReads + missing.length > MAX_REFERENCE_IDS || Date.now() >= deadline) return bounded(search);
      const checked = await readReferences(missing);
      referenceReads += missing.length;
      for (const id of missing) {
        if (!own(checked,id) || !Array.isArray(checked[id]) || checked[id].some(v => typeof v !== "string")) throw new CalendarValidationBlocked("Verifica riferimenti sostituzione incompleta.");
        refs[id] = [...checked[id]];
      }
      const linked = missing.filter(id => refs[id].length);
      if (linked.length) { rejected++; note("Sostituzioni con riferimenti collegati escluse: " + linked.join(", ") + "."); continue; }
    }
    const verified = validateProtectedCalendar({ ...snapshot, sporting: { ...evidence, replacementReferences: refs } }, baseCommand(plan));
    // Any discrepancy between speculative filtering and complete validation fails closed.
    if (verified.status !== "valid" || !verified.sporting) throw new CalendarValidationBlocked(verified.issues.join(" ") || "Verifica sportiva finale non riuscita.");
    return assistedResult("found", [], rejected, result);
  }
}
