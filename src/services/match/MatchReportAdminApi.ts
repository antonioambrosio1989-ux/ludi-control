import { auth } from "@/src/lib/firebase";
import type { MatchWizardData } from "@/src/types/MatchWizardData";

export type MatchReportPhase = "regular" | "final";
export type MatchReportIdentity = { id: string; seasonId: string; homeTeamId: string | number; awayTeamId: string | number };

export class MatchReportWriteError extends Error {}

async function call(input: object): Promise<number> {
  const user = auth.currentUser;
  if (!user) throw new Error("Accedi nuovamente come amministratore.");
  const response = await fetch("/api/admin/match-report", {
    method: "POST",
    cache: "no-store",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` },
    body: JSON.stringify(input),
  });
  const result = await response.json() as { ok?: boolean; version?: number; error?: string };
  if (!response.ok || result.ok !== true || typeof result.version !== "number") {
    throw new MatchReportWriteError(result.error || "Salvataggio del tabellino non riuscito.");
  }
  return result.version;
}

export const MatchReportAdminApi = {
  async saveDraft(phase: MatchReportPhase, report: MatchWizardData): Promise<void> {
    await call({ action: "draft", phase, matchId: report.matchId, report });
  },
  async publish(phase: MatchReportPhase, match: MatchReportIdentity, report: MatchWizardData, expectedVersion?: number): Promise<number> {
    return call({ action: "publish", phase, matchId: match.id, report, expectedVersion,
      expectedMatch: { seasonId: match.seasonId, homeTeamId: match.homeTeamId, awayTeamId: match.awayTeamId } });
  },
  async setMvpPhoto(matchId: string, photoUrl: string, expectedMvpPlayerId: string, expectedVersion: number): Promise<void> {
    await call({ action: "mvp-photo", phase: "regular", matchId, photoUrl, expectedMvpPlayerId, expectedVersion });
  },
};
