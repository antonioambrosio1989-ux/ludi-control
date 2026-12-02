import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FieldValue, GeoPoint, Timestamp, type Firestore, type Transaction } from "firebase-admin/firestore";
import { collectShadowPlayerKeys, prepareShadowIndex, readShadowRevision, shadowIndexEnabled, stageShadowIndex } from "@/src/services/player/playerMergeShadowIndex";

const key = (id: string) => createHash("sha256").update("identity\0" + id).digest("hex");
function enableDemo() {
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("LUDI_PLAYER_MERGE_ENABLED", "true");
  vi.stubEnv("LUDI_PLAYER_MERGE_V3_DEMO", "true");
  vi.stubEnv("LUDI_PLAYER_MERGE_V3_I5_DEMO", "true");
  vi.stubEnv("FIRESTORE_EMULATOR_HOST", "127.0.0.1:8188");
}
afterEach(() => { vi.unstubAllEnvs(); });

describe("V3-I5 shadow reference extraction and safety gate", () => {
  it("indexes known identities in nested maps, arrays and paths; not scalar substrings", () => {
    const result = collectShadowPlayerKeys("history/season__player_A", {
      players: [{playerId: "player_B"}], map: {player_C: 3}, label: "prefix-player_D",
      other: "unknown_id", score: 2,
    }, ["player_A", "player_B", "player_C", "player_D"]);
    expect(result).toEqual([key("player_A"), key("player_B"), key("player_C")].sort());
  });
  it("recognizes supported scalar SDK types and server timestamp", () => {
    expect(collectShadowPlayerKeys("records/r", {
      time: Timestamp.fromMillis(0), geo: new GeoPoint(1, 2), bytes: Buffer.from("player_A"),
      date: new Date(0), stamp: FieldValue.serverTimestamp(), playerId: "player_A",
    }, ["player_A"])).toEqual([key("player_A")]);
  });
  it("rejects transforms whose eventual values are unknown", () => {
    expect(() => collectShadowPlayerKeys("records/r", {players: FieldValue.arrayUnion("player_A")}, ["player_A"])).toThrow("SHADOW_UNSUPPORTED_TRANSFORM");
  });
  it("rejects unsupported values and metadata self-indexing", () => {
    expect(() => collectShadowPlayerKeys("records/r", {value: new Map()}, [])).toThrow("SHADOW_UNSUPPORTED_VALUE");
    expect(() => collectShadowPlayerKeys("playerMergeShadowIndexRows/r", {}, [])).toThrow("SHADOW_INVALID_PATH");
  });
  it("never reads or writes the shadow index in a production project, even with demo flags", async () => {
    enableDemo();
    const doc = vi.fn();
    const db = {projectId: "ludi-os", doc} as unknown as Firestore;
    const tx = {get: vi.fn(), set: vi.fn(), delete: vi.fn()} as unknown as Transaction;
    expect(shadowIndexEnabled(db)).toBe(false);
    expect(await readShadowRevision(db, tx)).toBeNull();
    expect(await prepareShadowIndex(db, tx)).toBeNull();
    stageShadowIndex(db, tx, null, [{path: "players/player_A", after: {}}]);
    expect(doc).not.toHaveBeenCalled();
    expect(tx.get).not.toHaveBeenCalled();
    expect(tx.set).not.toHaveBeenCalled();
    expect(tx.delete).not.toHaveBeenCalled();
  });
  it("rejects invalid shadow state and non-loopback demo", async () => {
    enableDemo();
    const values: Record<string, unknown> = {version: "v3-i6-shadow", coverage: "partial", authorization: true, epoch: 1};
    const db = {projectId: "demo-ludi-player-merge-v3", doc: () => ({get: async () => ({exists: true, get: (name: string) => values[name]})})} as unknown as Firestore;
    expect(shadowIndexEnabled(db)).toBe(true);
    await expect(readShadowRevision(db)).rejects.toThrow("SHADOW_REVISION_INVALID");
    vi.stubEnv("FIRESTORE_EMULATOR_HOST", "remote.example:8188");
    expect(shadowIndexEnabled(db)).toBe(false);
    expect(await readShadowRevision(db)).toBeNull();
  });
});

describe("V3-I6 candidate indexing", () => {
  it("prepares without reading players or any collection", async () => {
    enableDemo();
    const collection = vi.fn(() => { throw new Error("unexpected collection read"); });
    const db = {projectId: "demo-ludi-player-merge-v3", doc: vi.fn(() => ({})), collection} as unknown as Firestore;
    const get = vi.fn(async () => ({exists: false}));
    const tx = {get} as unknown as Transaction;
    expect(await prepareShadowIndex(db, tx, 0, ["new_player"])).toEqual({epoch: 0});
    expect(get).toHaveBeenCalledTimes(1);
    expect(collection).not.toHaveBeenCalled();
  });
  it("indexes candidate scalar and map keys without an existing profile", async () => {
    enableDemo();
    const set = vi.fn((_ref: unknown, _value: Record<string, unknown>) => undefined);
    const db = {projectId: "demo-ludi-player-merge-v3", doc: (path: string) => path,
      collection: (name: string) => ({doc: (id: string) => `${name}/${id}`})} as unknown as Firestore;
    const tx = {set} as unknown as Transaction;
    stageShadowIndex(db, tx, {epoch: 0}, [{path: "records/prefix_abcdefgh_more", after: {unregistered: "new_player", map: {another_player: 1}, note: "two words"}}]);
    const row = set.mock.calls[0][1];
    expect(row.playerKeys).toEqual(expect.arrayContaining([key("new_player"), key("another_player")]));
    expect(row.playerKeys).not.toContain(key("two words"));
    expect(row.pathKeys).toContain(createHash("sha256").update("path-prefix\0abcdefgh").digest("hex"));
    expect(row.pathKeys).toContain(createHash("sha256").update("path-prefix\0abc").digest("hex"));
    expect(row.authorization).toBe(false);
  });
});
