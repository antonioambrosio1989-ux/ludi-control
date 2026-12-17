/** Presentation only. Never pass reversed values to sporting computations or writes. */
export function displayMatchPair<T>(inverted: boolean | undefined, home: T, away: T): [T, T] {
  return inverted === true ? [away, home] : [home, away];
}
