import { validatePenaltyPolicy, assertAutomaticPenaltyRuleUnchanged, type StandingsPenaltyPolicy } from "./StandingsPenalties";

export type PenaltyRegistry = { revision: number; policy: StandingsPenaltyPolicy };
export type PenaltyCommand =
  | { kind: "manual"; expectedRevision: number; teamId: string; points: number }
  | { kind: "automatic"; expectedRevision: number; lastMatches: number; pointsPerLoss: number; confirmation: "CONFERMA REGOLA" };

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const keys = (v: Record<string, unknown>, expected: string[]) =>
  Object.keys(v).sort().join("|") === expected.slice().sort().join("|");
const integer = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
export const emptyPenaltyRegistry = (): PenaltyRegistry => ({revision: 0, policy: {version: 1, manual: []}});

export function readPenaltyRegistry(raw: unknown, registered: readonly string[]): PenaltyRegistry {
  if (!record(raw) || !keys(raw, ["revision","policy"]) || !integer(raw.revision) || raw.revision < 1 ||
      !record(raw.policy) || raw.policy.version !== 1 || !Array.isArray(raw.policy.manual) ||
      !keys(raw.policy, Object.hasOwn(raw.policy,"automatic") ? ["version","manual","automatic"] : ["version","manual"]))
    throw Error("Registro penalizzazioni non valido.");
  for (const row of raw.policy.manual) {
    if (!record(row) || !keys(row,["teamId","points"]) || typeof row.teamId !== "string" || !integer(row.points))
      throw Error("Voce manuale non valida.");
  }
  if (Object.hasOwn(raw.policy,"automatic")) {
    const a=raw.policy.automatic;
    if (!record(a) || !keys(a,["lastMatches","pointsPerLoss"]) || !integer(a.lastMatches) || !integer(a.pointsPerLoss))
      throw Error("Regola automatica non valida.");
  }
  return {revision:raw.revision, policy:validatePenaltyPolicy(raw.policy as unknown as StandingsPenaltyPolicy, registered)};
}

export function parsePenaltyCommand(raw: unknown): PenaltyCommand {
  if (!record(raw) || !integer(raw.expectedRevision)) throw Error("Comando non valido.");
  if (raw.kind === "manual" && keys(raw,["kind","expectedRevision","teamId","points"]) &&
      typeof raw.teamId === "string" && integer(raw.points) && raw.points <= 1000)
    return {kind:"manual", expectedRevision:raw.expectedRevision, teamId:raw.teamId, points:raw.points};
  if (raw.kind === "automatic" && keys(raw,["kind","expectedRevision","lastMatches","pointsPerLoss","confirmation"]) &&
      integer(raw.lastMatches) && raw.lastMatches <= 5 && integer(raw.pointsPerLoss) && raw.pointsPerLoss <= 1000 &&
      raw.confirmation === "CONFERMA REGOLA")
    return {kind:"automatic", expectedRevision:raw.expectedRevision,lastMatches:raw.lastMatches,
      pointsPerLoss:raw.pointsPerLoss, confirmation:raw.confirmation};
  throw Error("Comando non valido.");
}

export function planPenaltyChange(current: PenaltyRegistry, input: unknown, registered: readonly string[], active: readonly string[]):
    {changed:boolean; next:PenaltyRegistry} {
  const cmd=parsePenaltyCommand(input);
  const old=validatePenaltyPolicy(current.policy,registered);
  if (!integer(current.revision) || current.revision === Number.MAX_SAFE_INTEGER) throw Error("Revisione non valida.");
  if (cmd.expectedRevision !== current.revision) throw Error("Registro aggiornato: ricaricare prima di confermare.");
  if (new Set(active).size !== active.length || active.some(id=>!registered.includes(id))) throw Error("Iscrizioni attive non valide.");
  let next: StandingsPenaltyPolicy;
  if (cmd.kind === "manual") {
    if (!active.includes(cmd.teamId)) throw Error("Squadra non iscritta o non attiva.");
    next={...old,manual:[...old.manual.filter(row=>row.teamId!==cmd.teamId),
      ...(cmd.points ? [{teamId:cmd.teamId,points:cmd.points}] : [])]};
  } else {
    next={...old,automatic:{lastMatches:cmd.lastMatches,pointsPerLoss:cmd.pointsPerLoss}};
  }
  next=validatePenaltyPolicy(next,registered);
  assertAutomaticPenaltyRuleUnchanged(old,next);
  if (JSON.stringify(old)===JSON.stringify(next)) return {changed:false,next:{revision:current.revision,policy:old}};
  return {changed:true,next:{revision:current.revision+1,policy:next}};
}
