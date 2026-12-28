import type { BuildXiCandidate } from "@/src/types/GamesVoting";

type NameParts = { firstName?: unknown; lastName?: unknown };
const clean = (value: unknown) => typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
const key = (value: unknown) => clean(value).normalize("NFC").toLocaleLowerCase("it");

// I nomi sono dati anagrafici, mai ricavati dividendo il nominativo sull'ultimo spazio.
export function buildXiNameFields(profile: NameParts): { firstName?: string; lastName?: string } {
  const firstName = clean(profile.firstName);
  const lastName = clean(profile.lastName);
  return { ...(firstName ? { firstName } : {}), ...(lastName ? { lastName } : {}) };
}

export function buildXiCardName(candidate: Pick<BuildXiCandidate, "playerName" | "lastName">): string {
  return clean(candidate.lastName) || clean(candidate.playerName);
}

// Snapshot precedenti: integra soltanto in lettura, per ID e nominativo concordante.
// Se il profilo non esiste o è stato rinominato, conserva il nominativo storico intero.
export function withLegacyBuildXiName(candidate: BuildXiCandidate, profile?: NameParts): BuildXiCandidate {
  if (clean(candidate.lastName) || !profile) return candidate;
  const fields = buildXiNameFields(profile);
  if (!fields.lastName || key([fields.firstName, fields.lastName].filter(Boolean).join(" ")) !== key(candidate.playerName)) return candidate;
  return { ...candidate, ...fields };
}

export function formatBuildXiAverageVote(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value)
    ? value.toLocaleString("it-IT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : "—";
}
