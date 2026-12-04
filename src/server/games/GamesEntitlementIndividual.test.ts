import { describe, it, expect, vi, beforeEach } from "vitest";
const state = vi.hoisted(() => ({ docs: new Map<string, Record<string, unknown>>(), reads: [] as string[] }));
vi.mock("server-only", () => ({}));
vi.mock("@/src/lib/firebaseAdmin", () => ({ adminDb: { collection: (name: string) => ({
  doc: (id: string) => ({ get: async () => { state.reads.push(name); const data = state.docs.get(`${name}/${id}`); return { exists: !!data, data: () => data }; } }),
  where: () => ({ get: async () => { state.reads.push(name); return { docs: [...state.docs.entries()].filter(([k]) => k.startsWith(name + "/")).map(([,v]) => ({ data: () => v })) }; } }),
}) } }));
import { resolveGameEntitlement, getUserGamesAccessSummary, buildGamesGamePurchaseId } from "./GamesEntitlementServer";
const args = { userId: "u", gamesSeasonId: "s", gameId: "g" };
const key = "gamesGamePurchases/" + buildGamesGamePurchaseId(args);
beforeEach(() => { state.docs.clear(); state.reads.length = 0; state.docs.set("gamesGames/g", { priceCents: 500 }); state.docs.set("gamesSubscriptions/u-s", { status: "active" }); });
describe("individual entitlement", () => {
  it("ignores legacy pass", async () => { expect((await resolveGameEntitlement(args)).hasAccess).toBe(false); expect(state.reads).not.toContain("gamesSubscriptions"); });
  it("accepts matching active purchase", async () => { state.docs.set(key, { ...args, status: "active" }); expect((await resolveGameEntitlement(args)).reason).toBe("single_game"); });
  it("rejects mismatched and revoked records", async () => { for (const record of [{ ...args, gameId: "other", status: "active" }, { ...args, status: "revoked" }]) { state.docs.set(key, record); expect((await resolveGameEntitlement(args)).hasAccess).toBe(false); } });
  it("preserves free and admin access", async () => { state.docs.set("gamesGames/g", { priceCents: 0 }); expect((await resolveGameEntitlement(args)).reason).toBe("free"); expect((await resolveGameEntitlement({ ...args, isAdmin: true })).reason).toBe("admin"); });
  it("summary never grants a pass", async () => { state.docs.set(key, { ...args, status: "active" }); expect(await getUserGamesAccessSummary(args)).toEqual({ hasGamesPass: false, purchasedGameIds: ["g"] }); });
});


describe("edition boundaries", () => {
  it("rejects legacy and previous edition grants for a new edition", async () => {
    state.docs.set("gamesGames/g", { priceCents: 500, accessEditionId: "edition-2" });
    for (const record of [{ ...args, status: "active" }, { ...args, status: "active", accessEditionId: "edition-1" }]) {
      state.docs.set(key, record);
      expect((await resolveGameEntitlement(args)).hasAccess).toBe(false);
      expect((await getUserGamesAccessSummary(args)).purchasedGameIds).toEqual([]);
    }
    state.docs.set(key, { ...args, status: "active", accessEditionId: "edition-2" });
    expect((await resolveGameEntitlement(args)).hasAccess).toBe(true);
    expect((await getUserGamesAccessSummary(args)).purchasedGameIds).toEqual(["g"]);
  });
  it("rejects expired game and expired grant independently", async () => {
    state.docs.set(key, { ...args, status: "active" });
    state.docs.set("gamesGames/g", { priceCents: 500, accessEndsAt: new Date(Date.now() - 1000) });
    expect((await resolveGameEntitlement(args)).hasAccess).toBe(false);
    expect((await getUserGamesAccessSummary(args)).purchasedGameIds).toEqual([]);
    state.docs.set("gamesGames/g", { priceCents: 500 });
    state.docs.set(key, { ...args, status: "active", accessEndsAt: new Date(Date.now() - 1000) });
    expect((await resolveGameEntitlement(args)).hasAccess).toBe(false);
  });
  it("fails closed on malformed deadline and suppressed game", async () => {
    state.docs.set(key, { ...args, status: "active" });
    for (const game of [{ priceCents: 500, accessEndsAt: "invalid" }, { priceCents: 500, status: "suppressed" }]) {
      state.docs.set("gamesGames/g", game);
      expect((await resolveGameEntitlement(args)).hasAccess).toBe(false);
    }
  });
  it("accepts a matching unexpired grant", async () => {
    const future = new Date(Date.now() + 60000);
    state.docs.set("gamesGames/g", { priceCents: 500, accessEditionId: "edition-1", accessEndsAt: future });
    state.docs.set(key, { ...args, status: "active", accessEditionId: "edition-1", accessEndsAt: future });
    expect((await resolveGameEntitlement(args)).hasAccess).toBe(true);
  });
});
