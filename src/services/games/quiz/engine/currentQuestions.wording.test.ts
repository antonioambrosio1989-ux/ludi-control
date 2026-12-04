import { describe, expect, it } from "vitest";
import { currentLeaderPrompt } from "./currentQuestions";

describe("Weekly Quiz: formulazione stagione corrente", () => {
  it("mantiene solo la competizione e il riferimento temporale corrente", () => {
    expect(currentLeaderPrompt("goals", "gol", "Premier League")).toBe("Chi è il capocannoniere della Premier League in questo momento?");
    expect(currentLeaderPrompt("assists", "assist", "Championship")).toBe("Chi è in testa per assist nella Championship in questo momento?");
    expect(currentLeaderPrompt("mvp", "premi MVP", "League One")).toBe("Chi è in testa per premi MVP nella League One in questo momento?");
  });
});
