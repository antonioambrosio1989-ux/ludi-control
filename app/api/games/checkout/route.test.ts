import { describe, expect, it, vi } from "vitest";

const createCheckoutSession = vi.hoisted(() => vi.fn());
vi.mock("@/src/lib/stripe", () => ({ stripe: { checkout: { sessions: { create: createCheckoutSession } } } }));
import { POST } from "./route";

describe("Games checkout disabled", () => {
  it.each(["games_pass", "single_game"])("blocks %s even with authorization", async (purchaseType) => {
    const response = await POST(new Request("https://example.test/api/games/checkout", {
      method: "POST", headers: { Authorization: "Bearer example", "Content-Type": "application/json" },
      body: JSON.stringify({ purchaseType, gamesSeasonId: "season", gameId: "game" }),
    }));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "GAMES_CHECKOUT_DISABLED" });
    expect(createCheckoutSession).not.toHaveBeenCalled();
  });
  it("blocks malformed requests without initiating payment", async () => {
    const response = await POST(new Request("https://example.test/api/games/checkout", { method: "POST", body: "invalid" }));
    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(createCheckoutSession).not.toHaveBeenCalled();
  });
});
