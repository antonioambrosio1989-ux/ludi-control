import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  where,
  type Firestore,
  type Unsubscribe,
} from "firebase/firestore";
import type { FinalStagePlayer } from "@/src/types/FinalStagePlayer";

const COLLECTION_NAME = "finalStagePlayers";

function mapFinalStagePlayer(
  documentId: string,

  data:
    Record<
      string,
      unknown
    >,
): FinalStagePlayer {
  return {
    id:
      documentId,

    seasonId:
      typeof data.seasonId ===
      "string"
        ? data.seasonId
        : "",

    teamId:
      typeof data.teamId ===
      "string"
        ? data.teamId
        : "",

    playerId:
      typeof data.playerId ===
      "string"
        ? data.playerId
        : "",

    role:
      data.role as
        FinalStagePlayer["role"],

    shirtNumber:
      typeof data.shirtNumber ===
        "number" &&
      Number.isFinite(
        data.shirtNumber,
      )
        ? data.shirtNumber
        : undefined,

    createdAt:
      data.createdAt,

    updatedAt:
      data.updatedAt,
  };
}

// Shared read implementation; write paths are selected separately.
export function createFinalStageRosterReadRepository(db: Firestore) {
  return {
    /*
     * ========================================================
     * SUBSCRIBE BY SEASON
     * ========================================================
     */

    subscribeBySeason(
      seasonId:
        string,

      onChange:
        (
          players:
            FinalStagePlayer[],
        ) => void,

      onError?:
        (
          error:
            Error,
        ) => void,
    ): Unsubscribe {
      const normalizedSeasonId =
        seasonId.trim();

      const playersQuery =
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
        );

      return onSnapshot(
        playersQuery,

        (
          snapshot,
        ) => {
          const players =
            snapshot.docs.map(
              (
                currentDocument,
              ) =>
                mapFinalStagePlayer(
                  currentDocument.id,

                  currentDocument.data(),
                ),
            );

          onChange(
            players,
          );
        },

        (
          error,
        ) => {
          console.error(
            "Errore caricamento giocatori fasi finali:",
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
     * GET BY SEASON
     * ========================================================
     */

    async getBySeason(
      seasonId:
        string,
    ): Promise<
      FinalStagePlayer[]
    > {
      const normalizedSeasonId =
        seasonId.trim();

      if (
        !normalizedSeasonId
      ) {
        return [];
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
          ),
        );

      return snapshot.docs.map(
        (
          currentDocument,
        ) =>
          mapFinalStagePlayer(
            currentDocument.id,

            currentDocument.data(),
          ),
      );
    },

    /*
     * ========================================================
     * GET BY TEAM
     * ========================================================
     */

    async getByTeam({
      seasonId,
      teamId,
    }: {
      seasonId:
        string;

      teamId:
        string;
    }): Promise<
      FinalStagePlayer[]
    > {
      const normalizedSeasonId =
        seasonId.trim();

      const normalizedTeamId =
        teamId.trim();

      if (
        !normalizedSeasonId ||
        !normalizedTeamId
      ) {
        return [];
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

            where(
              "teamId",
              "==",
              normalizedTeamId,
            ),
          ),
        );

      return snapshot.docs.map(
        (
          currentDocument,
        ) =>
          mapFinalStagePlayer(
            currentDocument.id,

            currentDocument.data(),
          ),
      );
    },

    /*
     * ========================================================
     * GET BY ID
     * ========================================================
     */

    async getById(
      finalStagePlayerId:
        string,
    ): Promise<
      FinalStagePlayer |
      undefined
    > {
      const normalizedId =
        finalStagePlayerId.trim();

      if (
        !normalizedId
      ) {
        return undefined;
      }

      const snapshot =
        await getDoc(
          doc(
            db,
            COLLECTION_NAME,
            normalizedId,
          ),
        );

      if (
        !snapshot.exists()
      ) {
        return undefined;
      }

      return mapFinalStagePlayer(
        snapshot.id,

        snapshot.data(),
      );
    },

  };
}
