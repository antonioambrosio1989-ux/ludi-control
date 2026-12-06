import { getHistoricalByeCounts } from "./LudiHistoricalByes";
import type { MissingFixturePlan } from "./LudiMissingFixtures";

/** Generatore calendario Ludi: ricerca globale degli incroci e degli slot. */
export type CalendarFixture = {
  id: string;
  date: string;
  time: string;
  homeTeamId: string;
  awayTeamId: string;
};

type HistoricalMatch = {
  status: string;
  matchweek: number;
  homeTeamId: string | number;
  awayTeamId: string | number;
  date: string;
  time: string;
};

type Input = {
  teamIds: string[];
  withdrawnTeamIds?: string[];
  matches: readonly HistoricalMatch[];
  availability: Record<string, string[]>;
  weekStart: string;
  targetMatchweek: number;
  salt: number;
  /** Incroci completi gia mostrati per gli stessi dati di ingresso. */
  excludedSignatures?: readonly string[];
};

type Candidate = {
  first: string;
  second: string;
  slotIndex: number;
  preference: number;
  orderKey: number;
};

type Slot = { date: string; time: string; key: string };

export type OptimizedCalendar = CalendarFixture[] & {
  searchTruncated: boolean;
  missingFixturePlan: MissingFixturePlan;
  /** Identita della giornata indipendente da casa/trasferta e orari. */
  signature: string | null;
  alternativesExhausted: boolean;
};

export const LUDI_BYE_TEAM_ID = "__ludi_bye__";
const TIMES = ["20:30", "21:30", "22:30"] as const;

function hash(value: string, seed: number): number {
  let state = (2166136261 ^ seed) >>> 0;
  for (let index = 0; index < value.length; index += 1) {
    state ^= value.charCodeAt(index);
    state = Math.imul(state, 16777619) >>> 0;
  }
  return state >>> 0;
}

function addDays(dateText: string, days: number): string {
  const values = dateText.split("-").map(Number);
  const date = new Date(values[0], values[1] - 1, values[2] + days, 12);
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

function keyForPair(a: string, b: string): string {
  return [a, b].sort().join("|");
}

/**
 * Prima un abbinamento completo e valido, poi il massimo numero di
 * gare collocabili. Gli incontri senza orario restano nel piano, non nel draft.
 * La ricerca e limitata; searchTruncated segnala se il massimo non e provato.
 */
export function optimizeLudiSchedule(input: Input): OptimizedCalendar {
  const { availability, weekStart, targetMatchweek, salt } = input;
  const teamIds = Array.from(new Set(input.teamIds.map(String)));
  const matches = input.matches.filter((item) => item.status !== "cancelled");
  const old = matches.filter((item) => item.matchweek < targetMatchweek);
  const blockedPairs = new Set(matches.map((item) => keyForPair(String(item.homeTeamId), String(item.awayTeamId))));
  const usedDateTimes = new Set(matches.map((item) => `${item.date}|${item.time}`));
  const slots: Slot[] = [];
  for (let day = 0; day < 5; day += 1) {
    const date = addDays(weekStart, day);
    for (const time of TIMES) {
      if (!usedDateTimes.has(`${date}|${time}`)) slots.push({ date, time, key: `${day}|${time}` });
    }
  }

  // Contiamo anche le partite CONCLUSE contro squadre successivamente ritirate.
  // Nessuna partita storica viene annullata o riscritta.
  const byes = getHistoricalByeCounts({
    matches: input.matches,
    activeTeamIds: teamIds,
    withdrawnTeamIds: input.withdrawnTeamIds ?? [],
    beforeMatchweek: targetMatchweek,
  });
  const leastByes = Math.min(...byes.values());
  const eligibleByeTeams = teamIds.filter((team) => byes.get(team) === leastByes);

  const available = new Map<string, Set<string>>();
  const preferred = new Map<string, Set<string>>();
  for (const team of teamIds) {
    const raw = availability[team] ?? [];
    available.set(team, new Set(raw.map((key) => key.startsWith("preferred:") ? key.slice(10) : key)));
    preferred.set(team, new Set(raw.filter((key) => key.startsWith("preferred:")).map((key) => key.slice(10))));
  }

  const options = new Map(teamIds.map((team) => [team, [] as Candidate[]]));
  for (let firstIndex = 0; firstIndex < teamIds.length; firstIndex += 1) {
    for (let secondIndex = firstIndex + 1; secondIndex < teamIds.length; secondIndex += 1) {
      const first = teamIds[firstIndex];
      const second = teamIds[secondIndex];
      if (blockedPairs.has(keyForPair(first, second))) continue;
      for (let slotIndex = 0; slotIndex < slots.length; slotIndex += 1) {
        const key = slots[slotIndex].key;
        if (!available.get(first)?.has(key) || !available.get(second)?.has(key)) continue;
        const preference = Number(preferred.get(first)?.has(key)) + Number(preferred.get(second)?.has(key));
        const candidate = {
          first, second, slotIndex, preference,
          orderKey: hash(`${keyForPair(first, second)}|${key}`, salt),
        };
        options.get(first)!.push(candidate);
        options.get(second)!.push(candidate);
      }
    }
  }
  for (const choices of options.values()) {
    choices.sort((a, b) => b.preference - a.preference || a.orderKey - b.orderKey);
  }

  // Determina casa/trasferta dall'ultima giornata in cui entrambi hanno giocato;
  // in assenza di precedente usa un criterio stabile per la rigenerazione.
  const previousWeeks = [...new Set(old.map((match) => match.matchweek))].sort((a, b) => b - a);
  function homeTeam(a: string, b: string): string {
    for (const week of previousWeeks) {
      const first = old.find((item) => item.matchweek === week && [String(item.homeTeamId), String(item.awayTeamId)].includes(a));
      const second = old.find((item) => item.matchweek === week && [String(item.homeTeamId), String(item.awayTeamId)].includes(b));
      if (!first || !second) continue;
      const aHome = String(first.homeTeamId) === a;
      const bHome = String(second.homeTeamId) === b;
      if (aHome !== bHome) return aHome ? b : a;
    }
    return hash(`${a}|${b}|${targetMatchweek}`, salt) % 2 === 0 ? a : b;
  }

  // LUDI_COMPLETE_MATCHWEEK_V1: tutti gli incroci leciti sono candidati,
  // anche con zero slot comuni. Un piano incompleto non e una soluzione.
  const target = Math.floor(teamIds.length / 2);
  const MAX_PAIR_NODES = 500_000;
  let visited = 0;
  let searchTruncated = false;
  const excluded = new Set(input.excludedSignatures ?? []);
  let encounteredExcluded = false;
  type PairChoice = { a: string; b: string; choices: Candidate[] };
  type Solution = {
    pairs: PairChoice[];
    assigned: Candidate[];
    bye: string | undefined;
    signature: string;
    preference: number;
  };
  let winner: Solution | undefined;
  const partnerChoices = new Map(teamIds.map(team => [team, [] as PairChoice[]]));
  for (let i = 0; i < teamIds.length; i++) {
    for (let j = i + 1; j < teamIds.length; j++) {
      const a = teamIds[i], b = teamIds[j];
      if (blockedPairs.has(keyForPair(a, b))) continue;
      const candidates = (options.get(a) ?? []).filter(c =>
        (c.first === a && c.second === b) || (c.first === b && c.second === a));
      const pair = { a, b, choices: candidates };
      partnerChoices.get(a)!.push(pair);
      partnerChoices.get(b)!.push(pair);
    }
  }
  // Ordine stabile per tutti i tentativi dello stesso input. Le esclusioni
  // non cambiano l'albero esplorato, anche quando si raggiunge il budget.
  for (const pairs of partnerChoices.values()) {
    pairs.sort((a, b) => Number(b.choices.length > 0) - Number(a.choices.length > 0) ||
      a.choices.length - b.choices.length ||
      hash(keyForPair(a.a, a.b), salt) - hash(keyForPair(b.a, b.b), salt));
  }
  const upperBound = Math.min(target, new Set([...options.values()].flatMap(
    choices => choices.map(c => c.slotIndex))).size);

  // Matching bipartito massimo: una gara puo restare senza slot, ma non
  // deve impedire di collocare tutte le altre gare compatibili.
  function assignSlots(pairs: PairChoice[]): Candidate[] {
    const ownerBySlot = new Map<number, number>();
    const candidateByPair: Array<Candidate | undefined> = new Array(pairs.length);
    const order = pairs.map((_, index) => index)
      .sort((a, b) => pairs[a].choices.length - pairs[b].choices.length);
    function augment(pairIndex: number, seen: Set<number>): boolean {
      for (const candidate of pairs[pairIndex].choices) {
        if (seen.has(candidate.slotIndex)) continue;
        seen.add(candidate.slotIndex);
        const previous = ownerBySlot.get(candidate.slotIndex);
        if (previous === undefined || augment(previous, seen)) {
          ownerBySlot.set(candidate.slotIndex, pairIndex);
          candidateByPair[pairIndex] = candidate;
          return true;
        }
      }
      return false;
    }
    for (const index of order) augment(index, new Set<number>());
    return candidateByPair.filter((candidate): candidate is Candidate => candidate !== undefined);
  }

  function search(remaining: string[], selected: PairChoice[], bye?: string): boolean {
    if (++visited > MAX_PAIR_NODES) {
      searchTruncated = true;
      return false;
    }
    if (remaining.length === 0) {
      if (selected.length !== target) return false;
      const signature = JSON.stringify([bye ?? null, selected.map(p => keyForPair(p.a, p.b)).sort()]);
      if (excluded.has(signature)) {
        encounteredExcluded = true;
        return false;
      }
      const assigned = assignSlots(selected);
      const preference = assigned.reduce((sum, c) => sum + c.preference, 0);
      if (!winner || assigned.length > winner.assigned.length ||
          (assigned.length === winner.assigned.length && preference > winner.preference)) {
        winner = { pairs: selected.slice(), assigned, bye, signature, preference };
      }
      // Non possono esistere piu gare collocabili del limite teorico.
      // Le preferenze restano un criterio secondario, non esaustivo.
      return assigned.length === upperBound;
    }
    const remainingSet = new Set(remaining);
    let chosen = remaining[0];
    let chosenPairs: PairChoice[] = [];
    let minimumPartners = Number.POSITIVE_INFINITY;
    for (const team of remaining) {
      const valid = (partnerChoices.get(team) ?? []).filter(pair =>
        remainingSet.has(pair.a) && remainingSet.has(pair.b));
      if (valid.length < minimumPartners) {
        chosen = team;
        chosenPairs = valid;
        minimumPartners = valid.length;
      }
      if (minimumPartners === 0) return false;
    }
    for (const pair of chosenPairs) {
      const partner = pair.a === chosen ? pair.b : pair.a;
      selected.push(pair);
      const stop = search(remaining.filter(t => t !== chosen && t !== partner), selected, bye);
      selected.pop();
      if (stop) return true;
      if (searchTruncated) return false;
    }
    return false;
  }

  if (teamIds.length % 2 === 1) {
    for (const bye of eligibleByeTeams.slice().sort((a,b) => hash(a,salt) - hash(b,salt))) {
      if (search(teamIds.filter(t => t !== bye), [], bye) || searchTruncated) break;
    }
  } else if (teamIds.length > 0) {
    search(teamIds, []);
  }
  const solution = winner;
  if (!solution) {
    return Object.assign([] as CalendarFixture[], {
      searchTruncated,
      signature: null,
      alternativesExhausted: !searchTruncated && encounteredExcluded,
      missingFixturePlan: {
        fixtures: [], unresolvedTeamIds: teamIds, complete: false,
        byeNotAvailable: teamIds.length % 2 === 1 && eligibleByeTeams.length === 0,
      },
    });
  }
  const output = solution.assigned.map((item, index) => {
    const slot = slots[item.slotIndex];
    const home = homeTeam(item.first, item.second);
    return {
      id: `generated-${item.first}-${item.second}-${slot.date}-${slot.time}-${index}`,
      date: slot.date,
      time: slot.time,
      homeTeamId: home,
      awayTeamId: home === item.first ? item.second : item.first,
    };
  }).sort((a, b) => `${a.date}|${a.time}`.localeCompare(`${b.date}|${b.time}`));
  const assignedPairs = new Set(solution.assigned.map(c => keyForPair(c.first, c.second)));
  const occupiedSlots = new Set(solution.assigned.map(c => c.slotIndex));
  const missingFixtures = solution.pairs.filter(p => !assignedPairs.has(keyForPair(p.a, p.b))).map(p => {
    const home = homeTeam(p.a, p.b);
    return {
      homeTeamId: home,
      awayTeamId: home === p.a ? p.b : p.a,
      commonSlots: p.choices.filter(c => !occupiedSlots.has(c.slotIndex)).length,
      isBye: false,
    };
  });
  if (solution.bye) {
    output.push({
      id: `generated-bye-${targetMatchweek}-${solution.bye}`,
      date: weekStart,
      time: "00:00",
      homeTeamId: solution.bye,
      awayTeamId: LUDI_BYE_TEAM_ID,
    });
  }
  return Object.assign(output, {
    searchTruncated,
    signature: solution.signature,
    alternativesExhausted: false,
    missingFixturePlan: {
      fixtures: missingFixtures, unresolvedTeamIds: [], complete: true, byeNotAvailable: false,
    },
  });
}
