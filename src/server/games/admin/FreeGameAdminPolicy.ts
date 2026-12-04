export function isBetClub(game: Record<string, unknown>) {
  return /bet[\s_-]*club/i.test(`${game.slug ?? ""} ${game.name ?? ""}`);
}
export function validId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(value);
}
export function parseAccessSettings(body: Record<string, unknown>, game: Record<string, unknown>, now = Date.now()) {
  const carnet = isBetClub(game);
  const price = body.priceCents;
  const credits = body.carnetCredits;
  const ends = typeof body.accessEndsAt === "string" ? Date.parse(body.accessEndsAt) : NaN;
  if (typeof price !== "number" || !Number.isSafeInteger(price) || price < 0 || price > 100000) throw new Error("CONFIG_INVALID");
  if (!Number.isFinite(ends) || ends <= now || ends > now + 5 * 366 * 86400000) throw new Error("CONFIG_INVALID");
  if (carnet && (typeof credits !== "number" || !Number.isSafeInteger(credits) || credits < 1 || credits > 1000)) throw new Error("CONFIG_INVALID");
  return {priceCents: carnet ? 0 : price, ...(carnet ? {carnetCatalogPriceCents: price} : {}), accessEndsAt: new Date(ends), accessMode: carnet ? "carnet" : "single", freePredictionCarnetEnabled: carnet, carnetCredits: carnet ? credits as number : 0};
}
