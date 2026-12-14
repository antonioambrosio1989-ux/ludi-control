/** Organizational placement is separate from sporting history. No persistence here. */
export type CalendarPlacement = { matchweek: number; calendarMatchweek?: number; matchType?: string };

export function parseCalendarMatchweek(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 100
    ? value : undefined;
}

/** Only regular-season calendar views may use this value. Never use for sporting calculations. */
export function getCalendarMatchweek(match: CalendarPlacement): number {
  if (match.matchType && match.matchType !== "regularSeason") return match.matchweek;
  return parseCalendarMatchweek(match.calendarMatchweek) ?? match.matchweek;
}

/** Read-only grouping, retains original match objects and sporting references. */
export function groupCalendarMatches<T extends CalendarPlacement & { id: string }>(matches: readonly T[]): Map<number, T[]> {
  const groups = new Map<number, T[]>();
  const ids = new Set<string>();
  for (const match of matches) {
    if (!match.id || ids.has(match.id)) throw new Error("Identificativo partita mancante o duplicato.");
    ids.add(match.id);
    const week = getCalendarMatchweek(match);
    const group = groups.get(week);
    if (group) group.push(match);
    else groups.set(week, [match]);
  }
  return new Map([...groups].sort(([a], [b]) => a - b));
}

/** True only for actual changes to the regular-season calendar. */
export function hasCalendarOverride(match: CalendarPlacement): boolean {
  return getCalendarMatchweek(match) !== match.matchweek;
}

/** Latest organizational group, with original objects/IDs preserved. */
export function latestCalendarMatches<T extends CalendarPlacement & { id: string }>(matches: readonly T[]): T[] {
  const groups = groupCalendarMatches(matches);
  const latest = [...groups.keys()].at(-1);
  return latest === undefined ? [] : groups.get(latest) ?? [];
}
