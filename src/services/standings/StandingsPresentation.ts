/** Presentazione della classifica, separata dai calcoli sportivi. */
export const MAX_STANDING_OBJECTIVES = 200;
export const MAX_STANDING_NOTES = 50;
export const MAX_STANDING_LABEL_LENGTH = 200;
export const MAX_STANDING_NOTE_LENGTH = 2000;

export type StandingObjective = {
  label: string;
  from: number;
  to: number;
  color: string;
};

export type StandingsPresentation = {
  version: 1;
  objectives: StandingObjective[];
  notes: string[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Validazione anche sul confine di lettura, per documenti legacy o incompleti. */
export function validateStandingsPresentation(
  value: unknown,
  teamCount = Number.MAX_SAFE_INTEGER,
): StandingsPresentation {
  if (!Number.isSafeInteger(teamCount) || teamCount < 0) {
    throw new Error("Numero di squadre non valido.");
  }
  if (!isRecord(value) || value.version !== 1 ||
      !Array.isArray(value.objectives) || !Array.isArray(value.notes) ||
      value.objectives.length > MAX_STANDING_OBJECTIVES || value.notes.length > MAX_STANDING_NOTES) {
    throw new Error("Configurazione classifica non valida.");
  }
  const objectives: StandingObjective[] = value.objectives.map((objective: unknown, index: number) => {
    if (!isRecord(objective)) throw new Error(`Obiettivo ${index + 1} non valido.`);
    const { label, from, to, color } = objective;
    if (typeof label !== "string" || !label.trim() || label.trim().length > MAX_STANDING_LABEL_LENGTH) {
      throw new Error(`Inserisci un traguardo valido per l'obiettivo ${index + 1}.`);
    }
    if (typeof from !== "number" || typeof to !== "number" ||
        !Number.isSafeInteger(from) || !Number.isSafeInteger(to) ||
        from < 1 || to < from || to > teamCount) {
      throw new Error(`Intervallo di posizioni non valido per l'obiettivo ${index + 1}.`);
    }
    if (typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color)) {
      throw new Error(`Colore non valido per l'obiettivo ${index + 1}.`);
    }
    return { label: label.trim(), from, to, color: color.toUpperCase() };
  }).sort((a, b) => a.from - b.from);
  for (let index = 1; index < objectives.length; index += 1) {
    if (objectives[index].from <= objectives[index - 1].to) {
      throw new Error("Gli intervalli degli obiettivi non possono sovrapporsi.");
    }
  }
  const notes: string[] = value.notes.map((note: unknown, index: number) => {
    if (typeof note !== "string" || !note.trim() || note.trim().length > MAX_STANDING_NOTE_LENGTH) {
      throw new Error(`Nota ${index + 1} non valida.`);
    }
    return note.trim();
  });
  return { version: 1, objectives, notes };
}

/** Assente o non valida = legenda precedente. Una configurazione vuota e valida e' invece esplicita. */
export function parseStandingsPresentation(value: unknown): StandingsPresentation | undefined {
  try { return validateStandingsPresentation(value); }
  catch { return undefined; }
}

export function legacyStandingObjectives(
  competitionId?: string,
  teamCount = Number.MAX_SAFE_INTEGER,
): StandingObjective[] {
  const qualifyingColor = competitionId === "championship" ? "#F97316"
    : competitionId === "league-one" ? "#16A34A" : "#2563EB";
  return [
    { label: "Winners Regular Season", from: 1, to: 1, color: "#EF4444" },
    { label: "Qualificato ai quarti di finale", from: 2, to: 4, color: qualifyingColor },
    { label: "Spareggi per la Final Stage", from: 5, to: 12, color: "#CBD5E1" },
    { label: "Eliminati", from: 13, to: teamCount, color: "#991B1B" },
  ].filter((objective) => objective.from <= teamCount)
    .map((objective) => ({ ...objective, to: Math.min(objective.to, teamCount) }));
}

export function getStandingObjectiveColor(
  position: number,
  competitionId?: string,
  presentation?: StandingsPresentation,
): string | undefined {
  const objectives = presentation?.objectives ?? legacyStandingObjectives(competitionId);
  return objectives.find((objective) => position >= objective.from && position <= objective.to)?.color;
}
