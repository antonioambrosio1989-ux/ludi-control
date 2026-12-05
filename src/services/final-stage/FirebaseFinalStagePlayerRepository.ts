import { app, auth, db } from "@/src/lib/firebase";
import type { CreateFinalStagePlayerInput, FinalStagePlayer } from "@/src/types/FinalStagePlayer";
import { createFinalStageRosterReadRepository } from "./finalStageRosterReadRepository";
import { createFinalStageRosterServerCandidateClient } from "./finalStageRosterDemoClient";

export { createFirebaseFinalStagePlayerApiRepository } from "./finalStageRosterApiRepository";

// Local integration candidate: all writes use the guarded API, without a direct
// Firestore fallback. The adapter rejects non-demo project IDs before sending.
const writes = createFinalStageRosterServerCandidateClient({
  projectId: app.options.projectId ?? "",
  getIdToken: async () => auth.currentUser ? auth.currentUser.getIdToken() : null,
  transport: (path, init) => fetch(path, init),
});

export const FirebaseFinalStagePlayerRepository = {
  ...createFinalStageRosterReadRepository(db),
  ...writes,
  async replaceTeamPlayers(input: { seasonId: string; teamId: string; players: CreateFinalStagePlayerInput[]; expectedRoster: FinalStagePlayer[] }) {
    if (!Array.isArray(input.expectedRoster)) throw new Error("FINAL_STAGE_INVALID_REQUEST");
    return writes.replaceTeamPlayers(input);
  },
};
