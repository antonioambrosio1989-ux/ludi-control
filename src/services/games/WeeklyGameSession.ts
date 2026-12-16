/** Civil calendar dates, independently of numeric sporting rounds. */
export function weeklyGameWindow(reference: string): { sessionId: string; monday: string; endExclusive: string } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(reference)) return null;
  const date = new Date(`${reference}T12:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== reference) return null;
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  const monday = date.toISOString().slice(0, 10);
  date.setUTCDate(date.getUTCDate() + 5);
  return { sessionId: `week_${monday}`, monday, endExclusive: date.toISOString().slice(0, 10) };
}
export function romeGameDate(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const value = Object.fromEntries(parts.map(p => [p.type, p.value]));
  return `${value.year}-${value.month}-${value.day}`;
}
export function belongsToGameWindow(date: string, window: NonNullable<ReturnType<typeof weeklyGameWindow>>): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T12:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date && date >= window.monday && date < window.endExclusive;
}

// Numeric compatibility token for existing API clients; never a sporting matchweek.
export function gameWeekNumber(reference: string): number | null {
  const window = weeklyGameWindow(reference);
  return window ? Number(window.monday.replace(/-/g, "")) : null;
}
export function gameWeekDate(value: number): string | null {
  const s = String(value);
  if (!/^\d{8}$/.test(s)) return null;
  const date = `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  const window = weeklyGameWindow(date);
  return window?.monday === date ? date : null;
}
export function gameRoundKey(value: number): string {
  const date = gameWeekDate(value);
  return date ? `week_${date}` : `mw${value}`;
}
export function gameWeekLabel(value: number): string {
  const date = gameWeekDate(value);
  if (!date) return `Matchweek ${value}`;
  const end = new Date(`${date}T12:00:00Z`);
  end.setUTCDate(end.getUTCDate() + 4);
  const format = (day: string) => day.split("-").reverse().join("/");
  return `${format(date)} – ${format(end.toISOString().slice(0, 10))}`;
}
export function isCurrentGameWeek(value: number, now: Date = new Date()): boolean {
  const date = gameWeekDate(value);
  const window = date ? weeklyGameWindow(date) : null;
  return !!window && belongsToGameWindow(romeGameDate(now), window);
}
