import type { Firestore } from "firebase-admin/firestore";
import { assertPlayerMergeUnlocked } from "../../services/player/playerMergeWriteGuard";

export type InversionCommand = {
  matchId: string; seasonId: string; homeTeamId: string; awayTeamId: string;
  expectedInverted: boolean; inverted: boolean;
};

export function parseInversionCommand(raw: unknown): InversionCommand {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Richiesta non valida.");
  const value = raw as Record<string, unknown>;
  const id = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 180 && !v.includes("/");
  if (!id(value.matchId) || !id(value.seasonId) || !id(value.homeTeamId) || !id(value.awayTeamId) ||
      typeof value.expectedInverted !== "boolean" || typeof value.inverted !== "boolean" ||
      value.expectedInverted === value.inverted) throw new Error("Richiesta non valida.");
  return { matchId: value.matchId, seasonId: value.seasonId, homeTeamId: value.homeTeamId,
    awayTeamId: value.awayTeamId, expectedInverted: value.expectedInverted, inverted: value.inverted };
}

/** The only writable field. No sporting fields or timestamps are modified. */
export function buildMatchInversionPatch(command: InversionCommand, match: Record<string, unknown>,
  season: Record<string, unknown>): { displayInverted: boolean } {
  if (season.status !== "active") throw new Error("Stagione non modificabile.");
  if (match.seasonId !== command.seasonId || String(match.homeTeamId) !== command.homeTeamId ||
      String(match.awayTeamId) !== command.awayTeamId || command.homeTeamId === command.awayTeamId ||
      [command.homeTeamId, command.awayTeamId].includes("__ludi_bye__") ||
      (match.matchType !== undefined && match.matchType !== "regularSeason") ||
      !["scheduled", "postponed", "finished", "played", "walkover", "cancelled"].includes(String(match.status ?? "scheduled"))) {
    throw new Error("Partita non invertibile o cambiata: aggiornare il calendario.");
  }
  if ((match.displayInverted === true) !== command.expectedInverted) throw new Error("Orientamento cambiato: aggiornare il calendario.");
  return { displayInverted: command.inverted };
}

/** Transaction must read the authoritative match and season, then update one field only. */
export async function applyMatchDisplayInversion(db: Firestore, command: InversionCommand, enabled: () => boolean): Promise<void> {
  await db.runTransaction(async tx => {
    if (!enabled()) throw new Error("Scrittura non autorizzata.");
    await assertPlayerMergeUnlocked(db, tx);
    const matchRef = db.collection("matches").doc(command.matchId);
    const seasonRef = db.collection("seasons").doc(command.seasonId);
    const [match, season] = await Promise.all([tx.get(matchRef), tx.get(seasonRef)]);
    if (!match.exists || !season.exists) throw new Error("Partita o stagione non trovata.");
    tx.update(matchRef, buildMatchInversionPatch(command, match.data()!, season.data()!));
  });
}

type InversionDeps = {
  enabled: () => boolean;
  authorize: () => Promise<unknown>;
  readBody: () => Promise<unknown>;
  run: (command: InversionCommand) => Promise<void>;
  log?: (error: unknown) => void;
};
const answer = (body: object, status: number) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function handleInversionRequest(deps: InversionDeps): Promise<Response> {
  if (!deps.enabled()) return answer({ error: "Scrittura calendario non autorizzata." }, 403);
  try { await deps.authorize(); } catch { return answer({ error: "Accesso amministratore richiesto." }, 403); }
  let command: InversionCommand;
  try { command = parseInversionCommand(await deps.readBody()); }
  catch { return answer({ error: "Richiesta non valida." }, 400); }
  try {
    await deps.run(command);
    return answer({ ok: true, inverted: command.inverted }, 200);
  } catch (error) {
    deps.log?.(error);
    return answer({ error: "Inversione non confermata: aggiornare il calendario prima di ripetere." }, 409);
  }
}
