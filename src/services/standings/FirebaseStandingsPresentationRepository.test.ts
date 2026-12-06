import { beforeEach, describe, expect, it, vi } from "vitest";
import { saveStandingsPresentation } from "./FirebaseStandingsPresentationRepository";
import type { StandingsPresentation } from "./StandingsPresentation";

const mocks = vi.hoisted(() => ({ readEntries: vi.fn(), get: vi.fn(), update: vi.fn(), transaction: vi.fn() }));
vi.mock("@/src/lib/firebase", () => ({ db: {} }));
vi.mock("firebase/firestore", () => ({
  collection: () => ({}), doc: () => ({}), getDocsFromServer: mocks.readEntries,
  runTransaction: mocks.transaction, serverTimestamp: () => "server-time",
}));

const presentation: StandingsPresentation = {
  version: 1, objectives: [{ label: "  Spareggi  ", from: 2, to: 3, color: "#123abc" }], notes: [" Differenza reti. "] ,
};
const input = { seasonId: "s1", competitionId: "league-one", expected: undefined, presentation };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.readEntries.mockResolvedValue({ docs: ["a", "b", "c"].map((id) => ({ id, data: () => ({ teamId: id }) })) });
  mocks.get.mockResolvedValue({ exists: () => true, data: () => ({ competitionId: "league-one" }) });
  mocks.transaction.mockImplementation(async (_db: unknown, callback: (tx: { get: typeof mocks.get; update: typeof mocks.update }) => Promise<unknown>) => {
    void _db;
    return callback({ get: mocks.get, update: mocks.update });
  });
});

describe("salvataggio configurazione classifica", () => {
  it("aggiorna soltanto la presentazione della stagione e il timestamp", async () => {
    const result = await saveStandingsPresentation(input);
    expect(result).toEqual({ version: 1, objectives: [{ label: "Spareggi", from: 2, to: 3, color: "#123ABC" }], notes: ["Differenza reti."] });
    expect(mocks.update).toHaveBeenCalledTimes(1);
    expect(mocks.update).toHaveBeenCalledWith({}, { standingsPresentation: result, updatedAt: "server-time" });
  });
  it("blocca posizioni oltre le iscrizioni effettive prima della scrittura", async () => {
    mocks.readEntries.mockResolvedValue({ docs: [{ id: "a", data: () => ({ teamId: "a" }) }] });
    await expect(saveStandingsPresentation(input)).rejects.toThrow(/Intervallo/);
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
  it("non modifica una stagione di un'altra competizione", async () => {
    mocks.get.mockResolvedValue({ exists: () => true, data: () => ({ competitionId: "championship" }) });
    await expect(saveStandingsPresentation(input)).rejects.toThrow(/competizione/);
    expect(mocks.update).not.toHaveBeenCalled();
  });
  it("rifiuta la sovrascrittura di una configurazione cambiata da un'altra sessione", async () => {
    mocks.get.mockResolvedValue({ exists: () => true, data: () => ({ competitionId: "league-one", standingsPresentation: { version: 1, objectives: [], notes: ["Nota diversa"] } }) });
    await expect(saveStandingsPresentation(input)).rejects.toThrow(/altra sessione/);
    expect(mocks.update).not.toHaveBeenCalled();
  });
  it("non sovrascrive una versione di configurazione sconosciuta", async () => {
    mocks.get.mockResolvedValue({ exists: () => true, data: () => ({ competitionId: "league-one", standingsPresentation: { version: 2 } }) });
    await expect(saveStandingsPresentation(input)).rejects.toThrow(/non e' valida/);
    expect(mocks.update).not.toHaveBeenCalled();
  });
});
