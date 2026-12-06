import { describe, expect, it } from "vitest";
import {
  getStandingObjectiveColor, legacyStandingObjectives, parseStandingsPresentation,
  validateStandingsPresentation,
} from "./StandingsPresentation";

const objective = (from: number, to: number, label = "Spareggi", color = "#1a2b3c") => ({ label, from, to, color });

describe("presentazione classifica per stagione", () => {
  it("conserva i colori e le fasce legacy se la stagione non ha una configurazione", () => {
    expect(getStandingObjectiveColor(1, "league-one")).toBe("#EF4444");
    expect(getStandingObjectiveColor(2, "championship")).toBe("#F97316");
    expect(getStandingObjectiveColor(4, "league-one")).toBe("#16A34A");
    expect(getStandingObjectiveColor(2, "premier-league")).toBe("#2563EB");
    expect(getStandingObjectiveColor(12)).toBe("#CBD5E1");
    expect(getStandingObjectiveColor(14)).toBe("#991B1B");
    expect(legacyStandingObjectives("league-one", 9).map(({ from, to }) => [from, to])).toEqual([[1, 1], [2, 4], [5, 9]]);
  });
  it("usa esclusivamente le fasce personalizzate e lascia neutre le altre posizioni", () => {
    const presentation = validateStandingsPresentation({ version: 1, objectives: [objective(3, 5)], notes: [] }, 8);
    expect(getStandingObjectiveColor(1, "league-one", presentation)).toBeUndefined();
    expect(getStandingObjectiveColor(3, "league-one", presentation)).toBe("#1A2B3C");
    expect(getStandingObjectiveColor(5, "championship", presentation)).toBe("#1A2B3C");
    expect(getStandingObjectiveColor(6, "league-one", presentation)).toBeUndefined();
  });
  it("preserva l'ordine delle note, le righe interne e il testo libero", () => {
    const value = validateStandingsPresentation({ version: 1, objectives: [objective(5, 6), objective(1, 1, " Vincitore ")], notes: [" Pari punti: differenza reti. ", "Seconda nota\nNuova riga"] }, 6);
    expect(value.objectives.map((item) => item.from)).toEqual([1, 5]);
    expect(value.objectives[0].label).toBe("Vincitore");
    expect(value.notes).toEqual(["Pari punti: differenza reti.", "Seconda nota\nNuova riga"]);
    expect(parseStandingsPresentation(value)).toEqual(value);
  });
  it("distingue configurazione assente e configurazione vuota intenzionale", () => {
    expect(parseStandingsPresentation(undefined)).toBeUndefined();
    const value = validateStandingsPresentation({ version: 1, objectives: [], notes: [] }, 0);
    expect(getStandingObjectiveColor(1, "league-one", value)).toBeUndefined();
    expect(parseStandingsPresentation(value)).toEqual(value);
  });
  it.each([[0, 1], [2, 1], [1, 15], [1.5, 3]])("rifiuta l'intervallo %s-%s per 14 squadre", (from, to) => {
    expect(() => validateStandingsPresentation({ version: 1, objectives: [objective(from, to)], notes: [] }, 14)).toThrow(/Intervallo/);
  });
  it("rifiuta sovrapposizioni, etichette vuote, colori non validi e note vuote", () => {
    expect(() => validateStandingsPresentation({ version: 1, objectives: [objective(1, 3), objective(3, 4)], notes: [] }, 14)).toThrow(/sovrapporsi/);
    for (const bad of [objective(1, 2, " "), objective(1, 2, "Valido", "red")]) {
      expect(parseStandingsPresentation({ version: 1, objectives: [bad], notes: [] })).toBeUndefined();
    }
    expect(parseStandingsPresentation({ version: 1, objectives: [], notes: [""] })).toBeUndefined();
    expect(parseStandingsPresentation({ version: 2, objectives: [], notes: [] })).toBeUndefined();
  });
});
