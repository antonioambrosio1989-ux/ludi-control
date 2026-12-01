import { MatchReportAdminApi } from "@/src/services/match/MatchReportAdminApi";
import type { Match } from "@/src/types/Match";
import type { FinalStageMatch } from "@/src/types/FinalStageMatch";
import type { MatchWizardData } from "@/src/types/MatchWizardData";

// The API commits report, version, processing job and match in one guarded transaction.
export const AtomicMatchPublicationService = {
  publishMatch({ match, report, expectedVersion }: { match: Match; report: MatchWizardData; expectedVersion?: number }): Promise<number> {
    return MatchReportAdminApi.publish("regular", match, report, expectedVersion);
  },
  publishFinalStageMatch({ match, report, expectedVersion }: { match: FinalStageMatch; report: MatchWizardData; expectedVersion?: number }): Promise<number> {
    return MatchReportAdminApi.publish("final", match, report, expectedVersion);
  },
};
