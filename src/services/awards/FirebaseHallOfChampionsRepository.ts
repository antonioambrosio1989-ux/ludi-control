import { mapDocument } from "@/src/lib/firestore/mappers/HallOfChampionsDocumentMapper";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  where,
  type Unsubscribe,
} from "firebase/firestore";

import { db } from "@/src/lib/firebase";
import { writeHallOfChampions } from "./HallOfChampionsAdminApi";

import type {
  CreateHallOfChampionsEntryInput,
  HallOfChampionsEntry,
  UpdateHallOfChampionsEntryInput,
} from "@/src/types/HallOfChampionsEntry";

const COLLECTION_NAME =
  "hallOfChampions";


/*
 * ============================================================
 * HELPERS BASE
 * ============================================================
 */











/*
 * ============================================================
 * MARCATORI FINALE
 * ============================================================
 */



/*
 * ============================================================
 * ROSA CAMPIONE
 * ============================================================
 */



/*
 * ============================================================
 * MINUTI GOL TABELLINO FINALE
 * ============================================================
 */



/*
 * ============================================================
 * RIGORI TABELLINO FINALE
 * ============================================================
 */



/*
 * ============================================================
 * GIOCATORI TABELLINO FINALE
 * ============================================================
 */



/*
 * ============================================================
 * TABELLINO COMPLETO FINALE
 * ============================================================
 */



/*
 * ============================================================
 * MAPPING DOCUMENTO FIRESTORE
 * ============================================================
 */



/*
 * ============================================================
 * GET BY ID
 * ============================================================
 */

async function getById(
  entryId: string,
): Promise<
  HallOfChampionsEntry | undefined
> {
  const snapshot =
    await getDoc(
      doc(
        db,
        COLLECTION_NAME,
        entryId,
      ),
    );

  if (
    !snapshot.exists()
  ) {
    return undefined;
  }

  return mapDocument({
    id:
      snapshot.id,

    data: () =>
      snapshot.data(),
  });
}

/*
 * ============================================================
 * GET BY SEASON
 * ============================================================
 */

async function getBySeasonId(
  seasonId: string,
): Promise<
  HallOfChampionsEntry | undefined
> {
  const normalizedSeasonId =
    seasonId.trim();

  if (
    !normalizedSeasonId
  ) {
    return undefined;
  }

  const snapshot =
    await getDocs(
      query(
        collection(
          db,
          COLLECTION_NAME,
        ),

        where(
          "seasonId",
          "==",
          normalizedSeasonId,
        ),

        limit(
          1,
        ),
      ),
    );

  const firstDocument =
    snapshot.docs[0];

  if (
    !firstDocument
  ) {
    return undefined;
  }

  return mapDocument({
    id:
      firstDocument.id,

    data: () =>
      firstDocument.data(),
  });
}

/*
 * ============================================================
 * GET ALL
 * ============================================================
 */

async function getAll(): Promise<
  HallOfChampionsEntry[]
> {
  const snapshot =
    await getDocs(
      collection(
        db,
        COLLECTION_NAME,
      ),
    );

  return snapshot.docs.map(
    mapDocument,
  );
}

/*
 * ============================================================
 * VALIDAZIONE
 * ============================================================
 */

function validateInput(
  input:
    CreateHallOfChampionsEntryInput,
) {
  if (
    input.seasonName.trim()
      .length < 4
  ) {
    throw new Error(
      "Inserisci la stagione.",
    );
  }

  if (
    input.competitionName.trim()
      .length < 2
  ) {
    throw new Error(
      "Inserisci la competizione.",
    );
  }

  if (
    input.championTeamName.trim()
      .length < 2
  ) {
    throw new Error(
      "Inserisci la squadra campione.",
    );
  }

  if (
    input.runnerUpTeamName.trim()
      .length < 2
  ) {
    throw new Error(
      "Inserisci la squadra finalista.",
    );
  }

  if (
    input.championScore <
      0 ||
    input.runnerUpScore <
      0
  ) {
    throw new Error(
      "Il risultato della finale non è valido.",
    );
  }

  if (
    input.championPenalties !==
      undefined &&
    input.championPenalties <
      0
  ) {
    throw new Error(
      "Il risultato ai rigori della squadra campione non è valido.",
    );
  }

  if (
    input.runnerUpPenalties !==
      undefined &&
    input.runnerUpPenalties <
      0
  ) {
    throw new Error(
      "Il risultato ai rigori della squadra finalista non è valido.",
    );
  }
}

/*
 * ============================================================
 * MERGE PLAYER ID - HELPERS
 * ============================================================
 */

export const FirebaseHallOfChampionsRepository =
  {
    /*
     * ========================================================
     * SUBSCRIBE ALL
     * ========================================================
     */

    subscribeAll(
      onChange: (
        entries:
          HallOfChampionsEntry[],
      ) => void,

      onError?: (
        error: Error,
      ) => void,
    ): Unsubscribe {
      /*
       * Non usiamo orderBy("seasonName") qui.
       *
       * In Firestore orderBy esclude dalla query i documenti
       * che non possiedono il campo ordinato. Le entry legacy
       * più vecchie possono usare season / seasonLabel e quindi
       * non arrivavano mai alla pagina.
       */
      return onSnapshot(
        collection(
          db,
          COLLECTION_NAME,
        ),

        (
          snapshot,
        ) => {
          const entries =
            snapshot.docs
              .map(
                mapDocument,
              )
              .sort(
                (
                  first,
                  second,
                ) =>
                  second.seasonName.localeCompare(
                    first.seasonName,
                    "it",
                    {
                      numeric: true,
                    },
                  ),
              );

          onChange(
            entries,
          );
        },

        (
          error,
        ) => {
          console.error(
            "Errore caricamento Albo d'Oro:",
            error,
          );

          onError?.(
            error,
          );
        },
      );
    },

    /*
     * ========================================================
     * GET BY ID
     * ========================================================
     */

    async getById(
      entryId:
        string,
    ) {
      return getById(
        entryId,
      );
    },

    /*
     * ========================================================
     * GET BY SEASON ID
     * ========================================================
     */

    async getBySeasonId(
      seasonId:
        string,
    ) {
      return getBySeasonId(
        seasonId,
      );
    },

    /*
     * ========================================================
     * GET ALL
     * ========================================================
     */

    async getAll() {
      return getAll();
    },

    /*
     * ========================================================
     * CREATE
     * ========================================================
     */

    async create(
      input:
        CreateHallOfChampionsEntryInput,
      archiveToken?: string,
    ): Promise<string> {
      validateInput(
        input,
      );

      return writeHallOfChampions("create", undefined, {
            seasonId:
              input.seasonId ??
              null,

            seasonName:
              input.seasonName.trim(),

            competitionId:
  input.competitionId ??
  null,

            competitionName:
              input.competitionName.trim(),

            championTeamId:
              input.championTeamId ??
              null,

            championTeamName:
              input.championTeamName.trim(),

            runnerUpTeamId:
              input.runnerUpTeamId ??
              null,

            runnerUpTeamName:
              input.runnerUpTeamName.trim(),

            championScore:
              input.championScore,

            runnerUpScore:
              input.runnerUpScore,

            championPenalties:
              input.championPenalties ??
              null,

            runnerUpPenalties:
              input.runnerUpPenalties ??
              null,

            finalGoals:
              input.finalGoals,

            finalReport:
              input.finalReport ??
              null,

            winnerPhotoUrl:
              input.winnerPhotoUrl ??
              null,

            winnerPhotoKey:
              input.winnerPhotoKey ??
              null,

            finalMvpPhotoUrl:
              input.finalMvpPhotoUrl ??
              null,

            finalMvpPhotoKey:
              input.finalMvpPhotoKey ??
              null,

            roster:
              input.roster,

          }, archiveToken);
    },

    /*
     * ========================================================
     * UPDATE
     * ========================================================
     */

    async update(
      input:
        UpdateHallOfChampionsEntryInput,
      archiveToken?: string,
    ): Promise<void> {
      const existingEntry =
        await getById(
          input.entryId,
        );

      if (
        !existingEntry
      ) {
        throw new Error(
          "La voce dell'Albo d'Oro non esiste.",
        );
      }

      validateInput(
        input,
      );

      await writeHallOfChampions("update", input.entryId, {
          seasonId:
            input.seasonId ??
            null,

          seasonName:
            input.seasonName.trim(),

          competitionId:
  input.competitionId ??
  null,

          competitionName:
            input.competitionName.trim(),

          championTeamId:
            input.championTeamId ??
            null,

          championTeamName:
            input.championTeamName.trim(),

          runnerUpTeamId:
            input.runnerUpTeamId ??
            null,

          runnerUpTeamName:
            input.runnerUpTeamName.trim(),

          championScore:
            input.championScore,

          runnerUpScore:
            input.runnerUpScore,

          championPenalties:
            input.championPenalties ??
            null,

          runnerUpPenalties:
            input.runnerUpPenalties ??
            null,

          finalGoals:
            input.finalGoals,

          finalReport:
            input.finalReport ??
            null,

          winnerPhotoUrl:
            input.winnerPhotoUrl ??
            null,

          winnerPhotoKey:
            input.winnerPhotoKey ??
            null,

          finalMvpPhotoUrl:
            input.finalMvpPhotoUrl ??
            null,

          finalMvpPhotoKey:
            input.finalMvpPhotoKey ??
            null,

          roster:
            input.roster,

        }, archiveToken);
    },

    /*
     * ========================================================
     * MERGE RIFERIMENTI GIOCATORE
     * ========================================================
     *
     * sourcePlayerId:
     * profilo duplicato da eliminare.
     *
     * targetPlayerId:
     * profilo principale da conservare.
     *
     * Vengono aggiornati:
     *
     * - roster[].playerId
     * - finalReport.homePlayers[].playerId
     * - finalReport.awayPlayers[].playerId
     *
     * NON vengono modificati:
     *
     * - foto vincitori
     * - foto MVP
     * - risultati
     * - alias squadre
     * - marcatori
     * - voti
     * - minuti gol
     * - autoreti
     * ========================================================
     */

    async mergePlayerReferences(input: {sourcePlayerId: string; targetPlayerId: string}): Promise<void> {
      void input;
      throw new Error("Unione legacy disabilitata: usare Player Merge V3.");
    },

    /*
     * ========================================================
     * DELETE
     * ========================================================
     */

    async remove(
      entryId:
        string,
    ): Promise<void> {
      const existingEntry =
        await getById(
          entryId,
        );

      if (
        !existingEntry
      ) {
        throw new Error(
          "La voce dell'Albo d'Oro non esiste.",
        );
      }

      await writeHallOfChampions("delete", entryId);
    },
  };
