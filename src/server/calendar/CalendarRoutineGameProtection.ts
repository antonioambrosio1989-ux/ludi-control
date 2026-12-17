import { CalendarRoutineRejected, type CalendarRoutinePatch } from "../../services/calendar/CalendarRoutineOperations";
import { LUDI_HISTORICAL_BYE_TEAM_ID as BYE } from "../../services/calendar/LudiHistoricalByes";
import type { CalendarRow } from "./CalendarReorganizationValidator";

const reject = (message: string): never => { throw new CalendarRoutineRejected(message); };
const visible = (row: CalendarRow) => row.data.published !== false; // same as the Games servers
const kickoff = (row: CalendarRow) => {
  const { date, time } = row.data;
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) || typeof time !== "string" || !/^\d{2}:\d{2}$/.test(time))
    return reject(`Data/orario non verificabili ai fini Games: ${row.id}.`);
  return `${date} ${time}`;
};
const cutoff = (rows: readonly CalendarRow[]) => rows.map(kickoff).sort()[0];
function overlay(rows: readonly CalendarRow[], changes: readonly CalendarRoutinePatch[]): CalendarRow[] {
  const patches = new Map(changes.map(change => [change.matchId, change.patch]));
  return rows.map<CalendarRow>(row => ({ id: row.id, data: { ...row.data, ...patches.get(row.id) } }));
}
/** Prediction locks at the earliest fixture across every competition in the persisted ticket. */
export function assertPredictionCutoffUnchanged(roundId: string, matchIds: readonly string[], rows: readonly CalendarRow[], changes: readonly CalendarRoutinePatch[]) {
  if (!matchIds.length || new Set(matchIds).size !== matchIds.length) reject(`Round Prediction non verificabile: ${roundId}.`);
  const before = new Map(rows.map(row => [row.id, row]));
  const after = new Map(overlay(rows, changes).map(row => [row.id, row]));
  function selected(map: ReadonlyMap<string, CalendarRow>) {
    return matchIds.map(id => {
      const row = map.get(id);
      if (!row || !visible(row)) return reject(`Round Prediction con partite non pubblicate o mancanti: ${roundId}.`);
      return row;
    });
  }
  if (cutoff(selected(before)) !== cutoff(selected(after))) reject(`Operazione cambierebbe la scadenza Prediction (${roundId}). Revisione Games necessaria.`);
}
/** Survivor reads all published fixtures by SPORTING week, including those moved organizationally. */
export function assertSurvivorRoundsPreserved(rows: readonly CalendarRow[], changes: readonly CalendarRoutinePatch[]) {
  const changed = new Set(changes.map(change => change.matchId));
  const affected = new Set(rows.filter(row => changed.has(row.id)).map(row => row.data.matchweek));
  const updated = overlay(rows, changes);
  for (const week of affected) {
    const before = rows.filter(row => row.data.matchweek === week && visible(row));
    const after = updated.filter(row => row.data.matchweek === week && visible(row));
    if (!before.length && !after.length) continue;
    if (before.length) {
      const beforeIds = before.map(row => row.id).sort(), afterIds = after.map(row => row.id).sort();
      if (JSON.stringify(beforeIds) !== JSON.stringify(afterIds)) reject(`Pubblicazione parziale di una giornata Survivor già visibile (MW sportiva ${week}).`);
      if (cutoff(before) !== cutoff(after)) reject(`Operazione cambierebbe la scadenza Survivor (MW sportiva ${week}). Revisione Games necessaria.`);
    } else {
      // Do not open a new sporting round with only a subset of its real fixtures, or blank kickoff times.
      const real = updated.filter(row => row.data.matchweek === week && row.data.matchType !== "titlePlayoff" &&
        row.data.status !== "cancelled" && row.data.homeTeamId !== BYE && row.data.awayTeamId !== BYE);
      if (real.some(row => !visible(row))) reject(`Pubblicare insieme tutte le gare della MW sportiva ${week} per non aprire un Survivor incompleto.`);
      after.forEach(kickoff);
    }
  }
}

/** A V3 ticket owns its frozen cutoff; rescheduling must never extend the effective lock. */
export function assertWeeklyPredictionCutoffPreserved(roundId: string, matchIds: readonly string[], storedCutoff: unknown, rows: readonly CalendarRow[], changes: readonly CalendarRoutinePatch[]) {
  if (typeof storedCutoff !== "string" || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(storedCutoff) ||
      !matchIds.length || new Set(matchIds).size !== matchIds.length) return reject(`Round settimanale non verificabile: ${roundId}.`);
  const select = (source: readonly CalendarRow[]) => matchIds.map(id => {
    const row = source.find(r => r.id === id);
    if (!row || !visible(row)) return reject(`Partita del round mancante: ${roundId}.`);
    return row;
  });
  const before = [storedCutoff, cutoff(select(rows))].sort()[0];
  const after = [storedCutoff, cutoff(select(overlay(rows, changes)))].sort()[0];
  if (after > before) reject(`Operazione riaprirebbe la schedina Prediction (${roundId}).`);
}
