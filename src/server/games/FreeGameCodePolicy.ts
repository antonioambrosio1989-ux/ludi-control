import { isFreePredictionCarnet, validCreditCount } from "./FreePredictionCarnetPolicy";
export function validateFreeRedemption(code: Record<string,unknown> | undefined, game: Record<string,unknown> | undefined, season: Record<string,unknown> | undefined, gameId:string, seasonId:string, now=Date.now()): string | null {
  if (!code || code.type !== "free_game" || code.status !== "available" || code.gameId !== gameId || code.gamesSeasonId !== seasonId) return "Codice non valido o già utilizzato.";
  if (!game || season?.status !== "active" || !["active","waiting"].includes(String(game.status))) return "Gioco non disponibile.";
  if (typeof game.accessEditionId !== "string" || !game.accessEditionId.trim() || code.accessEditionId !== game.accessEditionId) return "Codice non valido per questa edizione.";
  if (game.accessMode === "carnet" || /bet[\s_-]*club/i.test(`${game.slug ?? ""} ${game.name ?? ""}`)) {
    if (!isFreePredictionCarnet(game) || !validCreditCount(code.carnetCredits) || code.carnetCredits === 0) return "Carnet gratuito non disponibile.";
  }
  for (const value of [code.expiresAt,game.accessEndsAt]) {
    if (value == null) continue;
    const ms = typeof value === "object" && typeof (value as {toMillis?:unknown}).toMillis === "function" ? (value as {toMillis:()=>number}).toMillis() : typeof value === "string" || typeof value === "number" || value instanceof Date ? new Date(value instanceof Date ? value.getTime() : value).getTime() : NaN;
    if (!Number.isFinite(ms) || now >= ms) return "Codice o edizione scaduti.";
  }
  return null;
}
