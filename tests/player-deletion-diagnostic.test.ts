import { describe, expect, it } from "vitest";
import type { Firestore } from "firebase-admin/firestore";
import { hasDeletionReference, inspectPlayerDeletion } from "../src/services/player/playerDeletionDiagnostic";

describe("R4.4D deletion diagnostic", () => {
  it("detects nested strings and map keys", () => {
    expect(hasDeletionReference({ rows: [{ playerId: "player-123" }] }, "player-123")).toBe(true);
    expect(hasDeletionReference({ "player-123": 1 }, "player-123")).toBe(true);
    expect(hasDeletionReference({ path: "players/player-123" }, "player-123")).toBe(true);
  });
  it("does not match unrelated values", () => {
    expect(hasDeletionReference({ rows: [1, null, false, "other"] }, "player-123")).toBe(false);
  });
  it("rejects unsupported values", () => {
    expect(() => hasDeletionReference(new Set(), "player-123")).toThrow("UNSUPPORTED_VALUE");
  });
  it("rejects non-demo before database access", async () => {
    await expect(inspectPlayerDeletion({ projectId: "ludi-os" } as unknown as Firestore, "player-123")).rejects.toThrow("DEMO_ONLY");
  });
});
