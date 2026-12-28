/** Pure identity decision. Never infer that two people are the same from a name/year. */
// Only the web lineup server generates this match/team-scoped identifier.
export const isPresidentWebLineupGuest = (value: unknown): boolean =>
  typeof value === "string" && /^guest_web_[a-f0-9]{32}$/.test(value);

export type IdentityCandidate = { id: string; competitionId: string; birthYear: number | null };
export type IdentityChoice = { kind: "existing"; playerId: string } | { kind: "new"; birthYear: number };
export type IdentityResolution = { kind: "choose" } | { kind: "existing"; playerId: string; birthYear: number | null } | { kind: "new"; birthYear: number | null };
// N18: explicit new homonyms from president links can only be kept for this
// match by the approval action. The separate roster action owns registration.
export function mayCreateProfileOnTemporaryApproval(guestId: unknown,
  resolution: IdentityResolution, rawChoice: unknown): boolean {
  return !isPresidentWebLineupGuest(guestId) && resolution.kind === "new" && rawChoice !== undefined;
}

export const normalizeIdentityPart = (value: string) => value.trim().toLocaleLowerCase("it")
  .normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ");

export function resolveLineupIdentity(candidates: readonly IdentityCandidate[], competitionId: string, guestYear: number | null,
  rawChoice: unknown, currentYear: number): IdentityResolution {
  const localCandidates = candidates.filter(candidate => candidate.competitionId === competitionId);
  if (rawChoice === undefined) return localCandidates.length ? {kind: "choose"} : {kind: "new", birthYear: guestYear};
  if (!rawChoice || typeof rawChoice !== "object" || Array.isArray(rawChoice)) throw new Error("Scelta identità non valida.");
  const choice = rawChoice as Record<string, unknown>;
  if (choice.kind === "existing") {
    const selected = localCandidates.find(candidate => candidate.id === choice.playerId);
    if (!selected) throw new Error("Il profilo selezionato non è più disponibile: ripeti la verifica.");
    if (guestYear !== null && selected.birthYear !== null && guestYear !== selected.birthYear)
      throw new Error("L'anno di nascita del profilo non coincide con i dati del giocatore: verifica e correggi il nominativo.");
    return {kind: "existing", playerId: selected.id, birthYear: selected.birthYear};
  }
  if (choice.kind === "new") {
    const year = choice.birthYear;
    if (typeof year !== "number" || !Number.isInteger(year) || year < 1900 || year > currentYear)
      throw new Error("Per registrare un nuovo omonimo indica un anno di nascita valido.");
    if (localCandidates.some(candidate => candidate.birthYear === year))
      throw new Error("Esiste già un omonimo con questo anno di nascita nella competizione: verifica il profilo esistente.");
    return {kind: "new", birthYear: year};
  }
  throw new Error("Scelta identità non valida.");
}
