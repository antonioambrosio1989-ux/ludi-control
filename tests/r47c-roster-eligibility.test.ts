import { describe, expect, it } from "vitest";
import { eligibleFinalStageMembership as eligible } from "../src/services/final-stage/finalStageRosterEligibility";
const target = { seasonId: "s", teamId: "t", playerId: "p", competitionId: "c" };
const row = { seasonId: "s", teamId: "t", playerId: "p", status: "active", createdAt: null };
describe("R4.7C roster eligibility", () => {
  it("accepts legacy null timestamp", () => expect(eligible([row], target)).toBe(true));
  it("accepts documented legacy joined date", () => expect(eligible([{ ...row, createdAt: undefined, joinedAt: "2025-02-28" }], target)).toBe(true));
  it("rejects missing evidence", () => expect(eligible([{ ...row, createdAt: undefined }], target)).toBe(false));
  it("rejects impossible dates", () => expect(eligible([{ ...row, createdAt: undefined, joinedAt: "2025-02-30" }], target)).toBe(false));
  it("accepts historical absent status", () => expect(eligible([{ ...row, status: undefined }], target)).toBe(true));
  it.each(["withdrawn", "unknown", null])("rejects status %s", status => expect(eligible([{ ...row, status }], target)).toBe(false));
  it.each(["inactive", "transferred"])("preserves historical %s eligibility", status => expect(eligible([{ ...row, status }], target)).toBe(true));
  it("rejects foreign season", () => expect(eligible([{ ...row, seasonId: "other" }], target)).toBe(false));
  it("rejects foreign team", () => expect(eligible([{ ...row, teamId: "other" }], target)).toBe(false));
  it("rejects conflicting competition", () => expect(eligible([{ ...row, competitionId: "other" }], target)).toBe(false));
  it("accepts matching competition", () => expect(eligible([{ ...row, competitionId: "c" }], target)).toBe(true));
  it("rejects duplicate membership", () => expect(eligible([row, row], target)).toBe(false));
  it("rejects ambiguous team membership", () => expect(eligible([row, { ...row, teamId: "other" }], target)).toBe(false));
});
