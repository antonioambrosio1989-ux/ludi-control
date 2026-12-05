import { afterEach, describe, expect, it, vi } from "vitest";
import { MergeReadMetrics, MergeScanBudget, MERGE_WORK_BUDGET_MS, INVENTORY_READINESS_BUDGET_MS, INVENTORY_LIMIT } from "@/src/services/player/playerMergeCollectionInventory";

afterEach(() => vi.restoreAllMocks());
describe("R6.1B diagnostic budget isolation", () => {
  it("keeps merge and restore default at 45 seconds", () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(0);
    const m = new MergeReadMetrics();
    clock.mockReturnValue(MERGE_WORK_BUDGET_MS - 1);
    expect(() => m.checkDeadline()).not.toThrow();
    clock.mockReturnValue(MERGE_WORK_BUDGET_MS);
    expect(() => m.checkDeadline()).toThrow("Tempo disponibile");
  });
  it("extends only diagnostic metrics to 240 seconds and preserves counters on failure", () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(0);
    const m = new MergeReadMetrics("inventory-readiness");
    m.collectionDiscoveryCalls = 123;
    clock.mockReturnValue(MERGE_WORK_BUDGET_MS);
    expect(() => m.checkDeadline()).not.toThrow();
    clock.mockReturnValue(INVENTORY_READINESS_BUDGET_MS);
    expect(() => m.checkDeadline()).toThrow("Tempo disponibile");
    expect(m.summary()).toMatchObject({collectionDiscoveryCalls:123, durationMs:240000, budgetMs:240000});
  });
  it("keeps the document ceiling for diagnostics", () => {
    const budget = new MergeScanBudget(new MergeReadMetrics("inventory-readiness"));
    budget.check(INVENTORY_LIMIT);
    expect(() => budget.check(1)).toThrow("limite");
  });
});
