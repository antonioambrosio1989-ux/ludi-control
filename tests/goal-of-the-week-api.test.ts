import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// Entirely in memory: no Firebase app, emulator, or live writes.
type Data = Record<string, unknown>;
type Ref = { path: string; id: string; collection: (name: string) => Collection };
type Collection = { path: string; doc: (id: string) => Ref; query: true };
const state = vi.hoisted(() => ({ docs: new Map<string, Record<string, unknown>>(), authorized: true, transactions: 0 }));
vi.mock("server-only", () => ({}));
vi.mock("@/src/lib/requireAdminApi", () => ({ requireAdminApi: async () => { if (!state.authorized) throw new Error("UNAUTHORIZED"); return { uid: "admin" }; } }));
vi.mock("@/src/services/player/playerMergeShadowIndex", () => ({ prepareShadowIndex: async () => null, stageShadowIndex: () => undefined }));
vi.mock("@/src/lib/firebaseAdmin", () => {
  const collection = (path: string): Collection => ({ path, query: true, doc: id => ref(`${path}/${id}`) });
  const ref = (path: string): Ref => ({ path, id: path.split("/").at(-1) ?? "", collection: name => collection(`${path}/${name}`) });
  const snap = (r: Ref) => ({ id: r.id, exists: state.docs.has(r.path), data: () => state.docs.get(r.path) });
  return { adminDb: {
    collection, doc: ref,
    runTransaction: async (fn: (tx: object) => Promise<void>) => {
      state.transactions++;
      const writes: (() => void)[] = [];
      const read = () => { if (writes.length) throw new Error("READ_AFTER_WRITE"); };
      await fn({
        get: async (r: Ref | Collection) => {
          read();
          if (!("query" in r)) return snap(r);
          return { docs: [...state.docs.keys()].filter(path => path.startsWith(`${r.path}/`) && !path.slice(r.path.length + 1).includes("/")).map(path => snap(ref(path))) };
        },
        getAll: async (...refs: Ref[]) => { read(); return refs.map(snap); },
        update: (r: Ref, value: Data) => { if (!state.docs.has(r.path)) throw new Error("MISSING"); writes.push(() => state.docs.set(r.path, { ...state.docs.get(r.path), ...value })); },
        create: (r: Ref, value: Data) => { if (state.docs.has(r.path)) throw new Error("EXISTS"); writes.push(() => state.docs.set(r.path, value)); },
      });
      writes.forEach(write => write());
    },
  } };
});
import { PATCH } from "@/app/api/admin/matchweek-awards/route";
const award = "matchweekAwards/s1-mw10";
const original = { seasonId: "s1", matchweek: 10, status: "published", confirmedMvpPlayerId: "mvp", updatedAt: "original-timestamp", ludiWeekPublished: true };
const selection = { matchId: "m1", playerId: "p1" };
const payload = { seasonId: "s1", matchweek: 10, selection, expected: null };
const call = (input: unknown = payload) => PATCH(new NextRequest("https://example.invalid/api/admin/matchweek-awards", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(input) }));
beforeEach(() => {
  state.docs.clear(); state.authorized = true; state.transactions = 0;
  state.docs.set(award, { ...original });
  state.docs.set("seasons/s1", { competitionId: "championship" });
  state.docs.set("matches/m1", { seasonId: "s1", matchweek: 10, homeTeamId: "a", awayTeamId: "b", status: "played", published: true });
  state.docs.set("players/p1", { competitionId: "championship" });
  state.docs.set("matchReports/m1", { seasonId: "s1", matchId: "m1", status: "published", data: { matchId: "m1", status: "played", goals: [{ type: "action", teamId: "a", scorerPlayerId: "p1" }] } });
});
describe("GOTW authenticated transaction", () => {
  it("rejects unauthenticated requests before transaction", async () => { state.authorized = false; expect((await call()).status).toBe(403); expect(state.transactions).toBe(0); });
  it("updates only GOTW; revocation preserves all existing awards", async () => {
    expect((await call()).status).toBe(200); expect(state.docs.get(award)).toEqual({ ...original, goalOfTheWeek: selection });
    expect((await call({ ...payload, selection: null, expected: selection })).status).toBe(200); expect(state.docs.get(award)).toEqual({ ...original, goalOfTheWeek: null });
  });
  it("creates a private draft if no prior awards exist", async () => { state.docs.delete(award); expect((await call()).status).toBe(200); expect(state.docs.get(award)).toMatchObject({ status: "draft", goalOfTheWeek: selection, confirmedTeamOfWeekPlayers: [] }); });
  it("rejects stale changes", async () => { expect((await call()).status).toBe(200); expect((await call()).status).toBe(409); expect(state.docs.get(award)?.goalOfTheWeek).toEqual(selection); });
  it("rejects players from other competitions", async () => { state.docs.set("players/p1", { competitionId: "other" }); expect((await call()).status).toBe(409); expect(state.docs.get(award)).toEqual(original); });
  it("rejects an own goal", async () => { state.docs.set("matchReports/m1", { matchId: "m1", status: "published", data: { matchId: "m1", goals: [{ type: "ownGoal", teamId: "a", scorerPlayerId: "p1" }] } }); expect((await call()).status).toBe(409); expect(state.docs.get(award)).toEqual(original); });
  it("rejects a match voided by an official withdrawal", async () => {
    state.docs.set("seasons/s1/withdrawalRegistrations/a", { seasonId: "s1", teamId: "a", state: "active", effectsApplied: true, policy: "void_all", activationCommitId: "c1" });
    expect((await call()).status).toBe(409); expect(state.docs.get(award)).toEqual(original);
  });
  it("rejects player merge lock and tombstones", async () => {
    state.docs.set("playerMergeLocks/global", {}); expect((await call()).status).toBe(409); state.docs.delete("playerMergeLocks/global");
    state.docs.set("playerMergeTombstones/p1", {}); expect((await call()).status).toBe(409); expect(state.docs.get(award)).toEqual(original);
  });
});
