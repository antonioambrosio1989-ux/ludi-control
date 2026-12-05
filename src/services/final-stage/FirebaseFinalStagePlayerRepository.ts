import { app, auth, db } from "@/src/lib/firebase";
import type { CreateFinalStagePlayerInput, FinalStagePlayer } from "@/src/types/FinalStagePlayer";
import { createFinalStageRosterReadRepository } from "./finalStageRosterReadRepository";
import { createFinalStageRosterOperationalClient } from "./finalStageRosterDemoClient";
import { productionOperationalClientEnabled } from "../operations/productionOperationalEnvironment";

export { createFirebaseFinalStagePlayerApiRepository } from "./finalStageRosterApiRepository";

// All writes use the guarded API, without a direct Firestore fallback.
const writes = createFinalStageRosterOperationalClient({
  projectId: app.options.projectId ?? "",
  getIdToken: async () => auth.currentUser ? auth.currentUser.getIdToken() : null,
  transport: (path, init) => fetch(path, init),
}, productionOperationalClientEnabled(process.env.NODE_ENV, app.options.projectId, process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATORS));

export const FirebaseFinalStagePlayerRepository = {
  ...createFinalStageRosterReadRepository(db),
  ...writes,
  async replaceTeamPlayers(input: { seasonId: string; teamId: string; players: CreateFinalStagePlayerInput[]; expectedRoster: FinalStagePlayer[] }) {
    if (!Array.isArray(input.expectedRoster)) throw new Error("FINAL_STAGE_INVALID_REQUEST");
    return writes.replaceTeamPlayers(input);
  },
};
