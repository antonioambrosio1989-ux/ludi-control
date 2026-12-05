import type { CreateFinalStagePlayerInput, FinalStagePlayer, UpdateFinalStagePlayerInput } from "@/src/types/FinalStagePlayer";
import { OPERATIONAL_PROJECT } from "../operations/productionOperationalEnvironment";

const DEMO_PROJECT = "demo-ludi-player-merge-v3";
const syntheticId = (id: string) => /^r44fs-[A-Za-z0-9_-]{1,160}$/.test(id);
type Identity = Pick<FinalStagePlayer, "id" | "seasonId" | "playerId">;
type Dependencies = {
  projectId: string;
  getIdToken: () => Promise<string | null>;
  transport: (path: string, init: RequestInit) => Promise<Response>;
};

// Explicit test adapter. Do not select this in the live repository.
export function createFinalStageRosterDemoClient(deps: Dependencies) {
  return createClient(deps, syntheticId);
}

// Preserve the existing demo-only adapter contract.
export function createFinalStageRosterServerCandidateClient(deps: Dependencies) {
  return createClient(deps, id => typeof id === "string" && /^[A-Za-z0-9_-]{1,180}$/.test(id));
}

// Only the actual live repository can opt into this client. Server authorization
// remains mandatory even if a caller manufactures its own request.
export function createFinalStageRosterOperationalClient(deps: Dependencies, productionEnabled: boolean) {
  return createClient(deps, id => typeof id === "string" && /^[A-Za-z0-9_-]{1,180}$/.test(id), productionEnabled);
}

function createClient(deps: Dependencies, validId: (id: string) => boolean, productionEnabled = false) {
  async function send(action: string, payload: object): Promise<void> {
    if (deps.projectId !== DEMO_PROJECT && !(productionEnabled && deps.projectId === OPERATIONAL_PROJECT)) throw new Error("DEMO_ONLY");
    const token = await deps.getIdToken();
    if (!token) throw new Error("ADMIN_AUTH_REQUIRED");
    const response = await deps.transport("/api/admin/final-stage-roster", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ action, payload }),
      redirect: "error",
      cache: "no-store",
    });
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => null);
      const code = body && typeof body === "object" && "error" in body ? body.error : null;
      throw new Error(typeof code === "string" && /^[A-Z_]+$/.test(code) ? code : "FINAL_STAGE_OPERATION_FAILED");
    }
    const body: unknown = await response.json();
    if (!body || typeof body !== "object" || !("result" in body)) throw new Error("FINAL_STAGE_INVALID_RESPONSE");
  }
  function identity(snapshot: Identity) {
    if (!validId(snapshot.seasonId) || !validId(snapshot.playerId) || !/^[A-Za-z0-9_-]{1,180}$/.test(snapshot.id))
      throw new Error("FINAL_STAGE_INVALID_REQUEST");
    return { seasonId: snapshot.seasonId, finalStagePlayerId: snapshot.id, expectedPlayerId: snapshot.playerId };
  }
  function rows(seasonId: string, players: CreateFinalStagePlayerInput[]) {
    if (!validId(seasonId) || players.some(row => row.seasonId !== seasonId || !validId(row.playerId) || !validId(row.teamId)))
      throw new Error("FINAL_STAGE_INVALID_REQUEST");
    return players.map(({ seasonId, playerId, teamId, role, shirtNumber }) => ({ seasonId, playerId, teamId, role, shirtNumber }));
  }
  return {
    async createMany(players: CreateFinalStagePlayerInput[]) {
      const seasonId = players[0]?.seasonId;
      if (!seasonId) throw new Error("FINAL_STAGE_INVALID_REQUEST");
      await send("import", { seasonId, players: rows(seasonId, players) });
    },
    async replaceTeamPlayers({ seasonId, teamId, players, expectedRoster }: {
      seasonId: string; teamId: string; players: CreateFinalStagePlayerInput[]; expectedRoster?: FinalStagePlayer[];
    }) {
      if (!validId(teamId) || players.some(row => row.teamId !== teamId) ||
          (expectedRoster !== undefined && (!Array.isArray(expectedRoster) || expectedRoster.some(row => row.seasonId !== seasonId || row.teamId !== teamId))))
        throw new Error("FINAL_STAGE_INVALID_REQUEST");
      const expected = expectedRoster?.map(({ id, playerId, role, shirtNumber }) => ({ id, playerId, role, shirtNumber: shirtNumber ?? null }));
      await send("replace", { seasonId, replaceTeamId: teamId, players: rows(seasonId, players), ...(expected !== undefined ? { expectedRoster: expected } : {}) });
    },
    async update(snapshot: Identity, input: UpdateFinalStagePlayerInput) {
      if (snapshot.id !== input.finalStagePlayerId || !validId(input.teamId)) throw new Error("FINAL_STAGE_INVALID_REQUEST");
      await send("update", { ...identity(snapshot), teamId: input.teamId, role: input.role, shirtNumber: input.shirtNumber });
    },
    async remove(snapshot: Identity) {
      await send("remove", identity(snapshot));
    },
  };
}
