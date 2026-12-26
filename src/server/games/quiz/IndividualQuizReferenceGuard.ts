import type { Firestore, Transaction } from "firebase-admin/firestore";
import { individualSeasonTombstonePath } from "../../../services/player/IndividualDeletionTombstone";

// Check only declared source identities; never resolve by name. Multi-season
// snapshots lack exact player/season pairs, so conservatively check all pairs
// within each question (not between unrelated questions).
const validId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,180}$/.test(id);
const LIMIT = 5000;
function ids(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > LIMIT || !value.every(validId)) {
    throw new Error("QUIZ_SOURCE_INVALID: riferimenti quiz da revisionare.");
  }
  return [...new Set<string>(value)];
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("QUIZ_SOURCE_INVALID: snapshot quiz da revisionare.");
  }
  return value as Record<string, unknown>;
}
export function quizReferencePaths(questions: readonly unknown[]): string[] {
  if (questions.length !== 7) throw new Error("QUIZ_SOURCE_INVALID: servono sette domande.");
  const paths = new Set<string>();
  for (const question of questions) {
    const source = record(record(question).sourceSnapshot);
    const players = ids(source.playerIds);
    const seasons = ids(source.seasonIds);
    if (players.length && !seasons.length) throw new Error("QUIZ_SOURCE_INVALID: stagione mancante.");
    if (players.length * seasons.length > LIMIT) throw new Error("QUIZ_SOURCE_LIMIT");
    for (const player of players) {
      paths.add("playerMergeTombstones/" + player);
      for (const season of seasons) paths.add(individualSeasonTombstonePath(season, player));
      if (paths.size > LIMIT) throw new Error("QUIZ_SOURCE_LIMIT");
    }
  }
  return [...paths];
}
export async function assertQuizReferencesCurrent(db: Firestore, tx: Transaction, questions: readonly unknown[]) {
  const paths = quizReferencePaths(questions);
  for (let offset = 0; offset < paths.length; offset += 200) {
    const batch = paths.slice(offset, offset + 200);
    const snapshots = await tx.getAll(...batch.map(path => db.doc(path)));
    const byPath = new Map(snapshots.map(snapshot => [snapshot.ref.path, snapshot.exists]));
    if (snapshots.length !== batch.length || batch.some(path => typeof byPath.get(path) !== "boolean")) {
      throw new Error("QUIZ_GUARD_READ: lettura incompleta.");
    }
    if (batch.some(path => byPath.get(path))) {
      throw new Error("QUIZ_PLAYER_ARCHIVED: domanda riferita a un giocatore archiviato o unito. Rigenerare e verificare.");
    }
  }
}
