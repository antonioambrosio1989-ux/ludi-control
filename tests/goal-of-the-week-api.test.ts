import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// Entirely in memory: no Firebase app, emulator, or live writes.
type Data = Record<string, unknown>;
type Ref = { path: string; id: string; collection: (name: string) => Collection };
type Collection = { path: string; doc: (id: string) => Ref; query: true; filter?: { field: string; value: unknown }; where: (field: string, operator: string, value: unknown) => Collection };
const state = vi.hoisted(() => ({ docs: new Map<string, Record<string, unknown>>(), authorized: true, transactions: 0 }));
vi.mock("server-only", () => ({}));
vi.mock("@/src/lib/requireAdminApi", () => ({ requireAdminApi: async () => { if (!state.authorized) throw new Error("UNAUTHORIZED"); return { uid: "admin" }; } }));
vi.mock("@/src/services/player/playerMergeShadowIndex", () => ({ prepareShadowIndex: async () => null, stageShadowIndex: () => undefined }));
vi.mock("@/src/lib/firebaseAdmin", () => {
  const collection = (path: string): Collection => ({ path, query: true, doc: id => ref(`${path}/${id}`), where: (field, _operator, value) => ({ ...collection(path), filter: { field, value } }) });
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
          return { docs: [...state.docs.keys()].filter(path => path.startsWith(`${r.path}/`) && !path.slice(r.path.length + 1).includes("/")).filter(path => !r.filter || state.docs.get(path)?.[r.filter.field] === r.filter.value).map(path => snap(ref(path))) };
        },
        getAll: async (...refs: Ref[]) => { read(); return refs.map(snap); },
        set: (r: Ref, value: Data) => { writes.push(() => state.docs.set(r.path, { ...state.docs.get(r.path), ...value })); },
        update: (r: Ref, value: Data) => { if (!state.docs.has(r.path)) throw new Error("MISSING"); writes.push(() => state.docs.set(r.path, { ...state.docs.get(r.path), ...value })); },
        create: (r: Ref, value: Data) => { if (state.docs.has(r.path)) throw new Error("EXISTS"); writes.push(() => state.docs.set(r.path, value)); },
      });
      writes.forEach(write => write());
    },
  } };
});
import { PATCH, POST } from "@/app/api/admin/matchweek-awards/route";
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

describe("Ludi Week straordinaria: transazione", () => {
  const range = { from: "2026-12-14", to: "2026-12-20" };
  const reviewedAwardMatchIds = ["m1", "m2"];
  const datePayload = { ...payload, reviewedAwardDateRange: range, reviewedAwardMatchIds };
  const post = (body: unknown) => POST(new NextRequest("https://example.invalid/api/admin/matchweek-awards", { method: "POST", body: JSON.stringify(body) }));
  const awards = {
    seasonId: "s1", matchweek: 10, reviewedAwardDateRange: range, reviewedAwardMatchIds,
    status: "published", topFiveConfirmed: true, suggestedLineup: { defenderPlayerIds: [], forwardPlayerIds: [] },
    confirmedLineup: { goalkeeperPlayerId: "p1", defenderPlayerIds: [], forwardPlayerIds: [] },
    confirmedTeamOfWeekPlayers: [{ playerId: "p1", playerName: "Player", teamId: "a", teamName: "A", role: "Portiere" }],
  };
  beforeEach(() => {
    state.docs.delete(award);
    state.docs.set("matches/m1", { ...state.docs.get("matches/m1"), date: range.from });
    state.docs.set("matches/m2", { ...state.docs.get("matches/m1"), date: range.to, matchweek: 6 });
    state.docs.set("matchReports/m2", { ...state.docs.get("matchReports/m1"), matchId: "m2", data: { matchId: "m2", status: "played", homePresentPlayerIds: ["p1"] } });
  });
  it("GOTW cross-matchweek freezes range and both canonical IDs", async () => {
    state.docs.set("matchReports/m2", { ...state.docs.get("matchReports/m2"), data: { matchId: "m2", status: "played", goals: [{ type: "action", teamId: "a", scorerPlayerId: "p1" }] } });
    expect((await call({ ...datePayload, selection: { ...selection, matchId: "m2" } })).status).toBe(200);
    expect(state.docs.get(award)).toMatchObject({ calendarAwardDateRange: range, calendarAwardMatchIds: reviewedAwardMatchIds, goalOfTheWeek: { ...selection, matchId: "m2" } });
  });
  it("rejects stale reviewed IDs or an unpublished report", async () => {
    expect((await call({ ...datePayload, reviewedAwardMatchIds: ["m1"] })).status).toBe(409);
    state.docs.delete("matchReports/m2");
    expect((await call(datePayload)).status).toBe(409);
    expect(state.docs.has(award)).toBe(false);
  });
  it("POST confirms period and rejects off-period participants", async () => {
    expect((await post({ ...awards, confirmedLineup: { ...awards.confirmedLineup, goalkeeperPlayerId: "outside" } })).status).toBe(409);
    expect(state.docs.has(award)).toBe(false);
    expect((await post(awards)).status).toBe(200);
    expect(state.docs.get(award)).toMatchObject({ calendarAwardDateRange: range, calendarAwardMatchIds: reviewedAwardMatchIds });
  });
  it("existing ordinary award cannot change mode", async () => {
    state.docs.set(award, { ...original });
    expect((await call(datePayload)).status).toBe(409);
    expect(state.docs.get(award)).toEqual(original);
  });
  it("revocation leaves range locked and frozen selection ignores newly played matches", async () => {
    expect((await call(datePayload)).status).toBe(200);
    expect((await call({ ...datePayload, selection: null, expected: selection })).status).toBe(200);
    expect(state.docs.get(award)).toMatchObject({ calendarAwardDateRange: range, calendarAwardMatchIds: reviewedAwardMatchIds, goalOfTheWeek: null });
    expect((await call({ ...datePayload, reviewedAwardDateRange: { ...range, to: "2026-12-21" } })).status).toBe(409);
    state.docs.set("matches/new", { ...state.docs.get("matches/m1") });
    state.docs.set("matches/m2", { ...state.docs.get("matches/m2"), date: "2026-12-22" });
    expect((await post(awards)).status).toBe(200);
    expect(state.docs.get(award)?.calendarAwardMatchIds).toEqual(reviewedAwardMatchIds);
  });
});
