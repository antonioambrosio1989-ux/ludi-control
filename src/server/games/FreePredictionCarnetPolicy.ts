// Free virtual predictions only. Never accept payments or paid entitlements here.
export function isFreePredictionCarnet(game: Record<string, unknown> | undefined): boolean {
  return !!game && game.accessMode === "carnet" && game.freePredictionCarnetEnabled === true && game.priceCents === 0 && game.status === "active" && typeof game.accessEditionId === "string" && !!game.accessEditionId.trim();
}
export function validCreditCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 1000;
}
export function readFreeCredits(purchase: Record<string, unknown> | undefined): number {
  return purchase?.accessMethod === "free_prediction_carnet" && purchase.amountTotal === 0 && validCreditCount(purchase.remainingCredits) ? purchase.remainingCredits : 0;
}
export function nextFreeCreditBalance(current: number, addition: unknown): number {
  if (!validCreditCount(current) || !validCreditCount(addition) || addition === 0 || !validCreditCount(current + addition)) throw new Error("CARNET_INVALID");
  return current + addition;
}
export function consumeFreeCredit(current: number): number {
  if (!validCreditCount(current) || current === 0) throw new Error("NO_PREDICTION_CREDITS");
  return current - 1;
}
