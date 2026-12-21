import { gameWeekDate, gameWeekLabel, weeklyGameWindow } from "../WeeklyGameSession";

/** Survivor alone uses the full Italian civil week, Monday through Sunday. */
export function survivorWeekWindow(reference: string, fullWeek = true) {
  const base = weeklyGameWindow(reference);
  if (!base || !fullWeek) return base;
  const end = new Date(`${base.monday}T12:00:00Z`);
  end.setUTCDate(end.getUTCDate() + 7);
  return { ...base, endExclusive: end.toISOString().slice(0, 10) };
}

export function survivorWeekLabel(value: number, endExclusive?: string): string {
  const date = gameWeekDate(value);
  if (!date) return gameWeekLabel(value);
  const end = new Date(`${endExclusive ?? survivorWeekWindow(date)!.endExclusive}T12:00:00Z`);
  if (!Number.isFinite(end.getTime())) return gameWeekLabel(value);
  end.setUTCDate(end.getUTCDate() - 1);
  const format = (day: string) => day.split("-").reverse().join("/");
  return `${format(date)} – ${format(end.toISOString().slice(0, 10))}`;
}
