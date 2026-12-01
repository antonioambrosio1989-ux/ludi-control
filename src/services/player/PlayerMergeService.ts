/** Legacy entry point: intentionally fail closed. Use the authenticated server API. */
export type MergePlayerProfilesInput = {
  targetPlayerId: string;
  sourcePlayerId: string;
  currentSeasonId?: string;
};
export type MergePlayerProfilesResult = {
  targetPlayerId: string;
  sourcePlayerId: string;
  targetPlayerName: string;
  sourcePlayerName: string;
};
export class PlayerMergeService {
  static async merge(input: MergePlayerProfilesInput): Promise<MergePlayerProfilesResult> {
    void input;
    throw new Error("Servizio legacy disabilitato. Utilizzare l'API server Player Merge.");
  }
}
