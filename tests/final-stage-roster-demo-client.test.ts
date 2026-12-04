import { describe, expect, it, vi } from "vitest";
import { createFinalStageRosterDemoClient } from "../src/services/final-stage/finalStageRosterDemoClient";

const row = { seasonId: "r44fs-season", teamId: "r44fs-team", playerId: "r44fs-player", role: "Portiere" as const };
const snapshot = { id: "registration1", seasonId: row.seasonId, playerId: row.playerId };
function setup(projectId = "demo-ludi-player-merge-v3") {
  const getIdToken = vi.fn(async (): Promise<string | null> => "demo-token");
  const transport = vi.fn(async (_path: string, _init: RequestInit) => { void _path; void _init; return Response.json({ result: {} }); });
  return { getIdToken, transport, client: createFinalStageRosterDemoClient({ projectId, getIdToken, transport }) };
}

describe("Final Stage demo client adapter", () => {
  it("rejects non-demo project before acquiring token or sending", async () => {
    const { client, getIdToken, transport } = setup("ludi-os");
    await expect(client.createMany([row])).rejects.toThrow("DEMO_ONLY");
    expect(getIdToken).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });
  it("sends authenticated import", async () => {
    const { client, transport } = setup();
    await client.createMany([row]);
    const [path, init] = transport.mock.calls[0];
    expect(path).toBe("/api/admin/final-stage-roster");
    expect(init.headers).toMatchObject({ Authorization: "Bearer demo-token" });
    expect(JSON.parse(String(init.body))).toEqual({ action: "import", payload: { seasonId: row.seasonId, players: [row] } });
  });
  it("sends empty replacement with explicit team", async () => {
    const { client, transport } = setup();
    await client.replaceTeamPlayers({ seasonId: row.seasonId, teamId: row.teamId, players: [] });
    expect(JSON.parse(String(transport.mock.calls[0][1].body))).toEqual({ action: "replace", payload: { seasonId: row.seasonId, replaceTeamId: row.teamId, players: [] } });
  });
  it("uses displayed identity for edit and removal", async () => {
    const { client, transport } = setup();
    await client.update(snapshot, { finalStagePlayerId: snapshot.id, teamId: row.teamId, role: row.role });
    await client.remove(snapshot);
    for (const [, init] of transport.mock.calls) expect(JSON.parse(String(init.body)).payload).toMatchObject({ expectedPlayerId: snapshot.playerId, finalStagePlayerId: snapshot.id });
  });
  it("rejects mismatched registration and mixed seasons", async () => {
    const { client, transport } = setup();
    await expect(client.update(snapshot, { finalStagePlayerId: "other", teamId: row.teamId, role: row.role })).rejects.toThrow("FINAL_STAGE_INVALID_REQUEST");
    await expect(client.createMany([row, { ...row, seasonId: "r44fs-other" }])).rejects.toThrow("FINAL_STAGE_INVALID_REQUEST");
    expect(transport).not.toHaveBeenCalled();
  });
  it("rejects missing token without sending", async () => {
    const { client, transport, getIdToken } = setup();
    getIdToken.mockResolvedValueOnce(null);
    await expect(client.remove(snapshot)).rejects.toThrow("ADMIN_AUTH_REQUIRED");
    expect(transport).not.toHaveBeenCalled();
  });
  it("propagates stale conflict without retry", async () => {
    const { client, transport } = setup();
    transport.mockResolvedValueOnce(Response.json({ error: "FINAL_STAGE_STALE_IDENTITY" }, { status: 409 }));
    await expect(client.remove(snapshot)).rejects.toThrow("FINAL_STAGE_STALE_IDENTITY");
    expect(transport).toHaveBeenCalledTimes(1);
  });
});
