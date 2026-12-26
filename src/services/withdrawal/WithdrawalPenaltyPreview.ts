import { buildOfficialPenaltyStandings } from "../standings/OfficialPenaltyStandings";
import type { OfficialPenaltySnapshot } from "../standings/OfficialPenaltySnapshot";
import type { StandingRow } from "../standings/StandingsCalculator";
import { calculateWithdrawalPolicy, type WithdrawalConfig } from "./WithdrawalRegistryRules";

export type WithdrawalPenaltyPreview = {
  before: StandingRow[];
  after: StandingRow[];
  removedTeamIds: string[];
};

/** A private, read-only simulation. The hypothetical registration never leaves
 * this function, and cannot activate a withdrawal or persist penalty points. */
export function buildWithdrawalPenaltyPreview(
  snapshot: OfficialPenaltySnapshot,
  teamId: string,
  config: WithdrawalConfig,
  effectiveMatchweek: number,
): WithdrawalPenaltyPreview | null {
  if (snapshot.registry === undefined) return null;
  const { policy } = calculateWithdrawalPolicy(config, effectiveMatchweek);
  const draft = snapshot.registrations.filter(r => r.id === teamId);
  if (snapshot.season.format !== config.format || draft.length !== 1 ||
      draft[0].data.teamId !== teamId || draft[0].data.seasonId !== snapshot.seasonId ||
      draft[0].data.state !== "draft_pending_activation" || draft[0].data.effectsApplied !== false ||
      draft[0].data.effectiveMatchweek !== effectiveMatchweek ||
      snapshot.entries.filter(e => e.id === teamId && e.data.status === "active").length !== 1) {
    throw Error("Bozza del ritiro o formato stagione cambiati: aggiornare l'anteprima.");
  }
  const before = buildOfficialPenaltyStandings(snapshot)?.rows;
  if (!before || !before.some(r => r.teamId === teamId)) throw Error("Classifica del ritiro non verificata.");
  // Second leg: nothing is awarded before maturation of each future walkover.
  if (policy === "retain_and_walkover") return {before, after: before, removedTeamIds: []};
  const proposed: OfficialPenaltySnapshot = {
    ...snapshot,
    registrations: snapshot.registrations.map(r => r.id !== teamId ? r : ({
      ...r,
      data: {...r.data, state: "active", effectsApplied: true, policy, activationCommitId: "simulation-only"},
    })),
  };
  const after = buildOfficialPenaltyStandings(proposed)?.rows;
  if (!after || after.some(r => r.teamId === teamId)) throw Error("Classifica simulata non verificata.");
  return { before, after, removedTeamIds: before.filter(r => !after.some(a => a.teamId === r.teamId)).map(r => r.teamId) };
}
