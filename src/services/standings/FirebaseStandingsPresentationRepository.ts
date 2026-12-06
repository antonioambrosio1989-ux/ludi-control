import { collection, doc, getDocsFromServer, runTransaction, serverTimestamp } from "firebase/firestore";
import { db } from "@/src/lib/firebase";
import { parseStandingsPresentation, validateStandingsPresentation, type StandingsPresentation } from "./StandingsPresentation";

/** Scrittura client protetta dalle regole admin della stagione e dai lock gia esistenti. */
export async function saveStandingsPresentation(input: {
  seasonId: string;
  competitionId: string;
  expected: StandingsPresentation | undefined;
  presentation: StandingsPresentation;
}): Promise<StandingsPresentation> {
  if (!input.seasonId || input.seasonId.includes("/") || !input.competitionId) {
    throw new Error("Stagione o competizione non valida.");
  }
  const seasonRef = doc(db, "seasons", input.seasonId);
  // Il limite delle posizioni viene verificato nuovamente sul server prima di salvare.
  // Contiamo le iscrizioni, anche storiche o ritirate, non tutte le squadre del club.
  const entries = await getDocsFromServer(collection(seasonRef, "teamEntries"));
  const teamCount = new Set(entries.docs.map((entry) => {
    const teamId = entry.data().teamId;
    return typeof teamId === "string" && teamId ? teamId : entry.id;
  })).size;
  const presentation = validateStandingsPresentation(input.presentation, teamCount);
  await runTransaction(db, async (transaction) => {
    const season = await transaction.get(seasonRef);
    if (!season.exists() || season.data().competitionId !== input.competitionId) {
      throw new Error("La stagione non appartiene alla competizione selezionata.");
    }
    const raw = season.data().standingsPresentation;
    const previous = parseStandingsPresentation(raw);
    if (raw !== undefined && !previous) {
      throw new Error("La configurazione salvata non e' valida. Nessuna sovrascrittura eseguita.");
    }
    if (JSON.stringify(previous) !== JSON.stringify(input.expected)) {
      throw new Error("La legenda e' stata modificata da un'altra sessione. Riapri la sezione prima di salvare.");
    }
    transaction.update(seasonRef, { standingsPresentation: presentation, updatedAt: serverTimestamp() });
  });
  return presentation;
}
