import { readLudiWeekDateScope } from "@/src/services/calendar/LudiWeekDateRange";
import {
  collection,
  doc,
  getDoc,
  onSnapshot,
  query,
  where,
  type Unsubscribe,
} from "firebase/firestore";

import { auth, db } from "@/src/lib/firebase";

import type {
  MatchweekAwardsLineup,
  MatchweekAwardsPlayerSnapshot,
  MatchweekAwardsPublication,
  SaveMatchweekAwardsInput,
} from "@/src/types/MatchweekAwardsPublication";

const COLLECTION_NAME =
  "matchweekAwards";

function createDocumentId({
  seasonId,
  matchweek,
}: {
  seasonId: string;
  matchweek: number;
}): string {
  return `${seasonId}-mw${matchweek}`;
}

function getStringArray(
  value: unknown,
): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .filter(
      (item): item is string =>
        typeof item === "string",
    )
    .map((item) => item.trim())
    .filter(Boolean);
}

function getOptionalString(
  value: unknown,
): string | undefined {
  if (
    typeof value !== "string"
  ) {
    return undefined;
  }

  const normalized =
    value.trim();

  return normalized || undefined;
}

function mapLineup(
  value: unknown,
): MatchweekAwardsLineup {
  const data =
    value &&
    typeof value === "object"
      ? value as Record<
          string,
          unknown
        >
      : {};

  return {
    goalkeeperPlayerId:
      getOptionalString(
        data.goalkeeperPlayerId,
      ),

    defenderPlayerIds:
      getStringArray(
        data.defenderPlayerIds,
      ),

    forwardPlayerIds:
      getStringArray(
        data.forwardPlayerIds,
      ),

    outfieldPlayerIds:
      getStringArray(
        data.outfieldPlayerIds,
      ),
  };
}

function mapPlayerSnapshot(
  value: unknown,
): MatchweekAwardsPlayerSnapshot | undefined {
  const data =
    value &&
    typeof value === "object"
      ? value as Record<string, unknown>
      : {};

  const playerId =
    getOptionalString(
      data.playerId,
    );

  if (!playerId) {
    return undefined;
  }

  return {
    playerId,
    playerName:
      String(data.playerName ?? ""),
    teamId:
      String(data.teamId ?? ""),
    teamName:
      String(data.teamName ?? ""),
    role:
      String(data.role ?? ""),
  };
}

function mapPlayerSnapshots(
  value: unknown,
): MatchweekAwardsPlayerSnapshot[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map(mapPlayerSnapshot)
    .filter(
      (
        player,
      ): player is MatchweekAwardsPlayerSnapshot =>
        Boolean(player),
    );
}

function mapPublication(
  documentId: string,
  data: Record<string, unknown>,
): MatchweekAwardsPublication {
  const dateScope = readLudiWeekDateScope(data);
  return {
    id: documentId,
    ...(dateScope ? { calendarAwardDateRange: dateScope.range } : {}),
    ...(data.calendarAwardMatchIds === undefined ? {} : { calendarAwardMatchIds: data.calendarAwardMatchIds as string[] }),
    goalOfTheWeek: (() => {
      const value = data.goalOfTheWeek;
      if (!value || typeof value !== "object") return undefined;
      const row = value as Record<string, unknown>;
      const matchId = getOptionalString(row.matchId);
      const playerId = getOptionalString(row.playerId);
      return matchId && playerId ? { matchId, playerId } : undefined;
    })(),

    seasonId:
      String(data.seasonId ?? ""),

    matchweek:
      typeof data.matchweek ===
        "number"
        ? data.matchweek
        : 0,

    suggestedMvpPlayerId:
      getOptionalString(
        data.suggestedMvpPlayerId,
      ),

    confirmedMvpPlayerId:
      getOptionalString(
        data.confirmedMvpPlayerId,
      ),

    confirmedMvpPlayer:
      mapPlayerSnapshot(
        data.confirmedMvpPlayer,
      ),

    suggestedLineup:
      mapLineup(
        data.suggestedLineup,
      ),

    confirmedLineup:
      mapLineup(
        data.confirmedLineup,
      ),

    confirmedTeamOfWeekPlayers:
      mapPlayerSnapshots(
        data.confirmedTeamOfWeekPlayers,
      ),

    status:
      data.status === "published"
        ? "published"
        : "draft",

    topFiveConfirmed:
      data.topFiveConfirmed === true,

    playerOfTheWeekConfirmed:
      data.playerOfTheWeekConfirmed === true,

    topFiveImageUrl:
      getOptionalString(
        data.topFiveImageUrl,
      ),

    topFiveImageKey:
      getOptionalString(
        data.topFiveImageKey,
      ),

    playerOfTheWeekImageUrl:
      getOptionalString(
        data.playerOfTheWeekImageUrl,
      ),

    playerOfTheWeekImageKey:
      getOptionalString(
        data.playerOfTheWeekImageKey,
      ),

    ludiWeekPublished:
      data.ludiWeekPublished === true,

    ludiWeekInstagramPostIds:
      data.ludiWeekInstagramPostIds &&
      typeof data.ludiWeekInstagramPostIds === "object"
        ? {
            gotw:
              getOptionalString(
                (
                  data.ludiWeekInstagramPostIds as Record<string, unknown>
                ).gotw,
              ),
          }
        : undefined,

    createdAt:
      data.createdAt,

    updatedAt:
      data.updatedAt,
  };
}

export const FirebaseMatchweekAwardsRepository =
  {
    async getByMatchweek({
      seasonId,
      matchweek,
    }: {
      seasonId: string;
      matchweek: number;
    }): Promise<
      MatchweekAwardsPublication | undefined
    > {
      const documentId =
        createDocumentId({
          seasonId,
          matchweek,
        });

      const snapshot =
        await getDoc(
          doc(
            db,
            COLLECTION_NAME,
            documentId,
          ),
        );

      if (!snapshot.exists()) {
        return undefined;
      }

      return mapPublication(
        snapshot.id,
        snapshot.data(),
      );
    },

    subscribePublishedBySeason(
      seasonId: string,
      onChange: (
        publications: MatchweekAwardsPublication[],
      ) => void,
      onError?: (error: Error) => void,
      ludiWeekOnly = false,
    ): Unsubscribe {
      const normalizedSeasonId =
        seasonId.trim();

      if (!normalizedSeasonId) {
        onChange([]);
        return () => undefined;
      }

      return onSnapshot(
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
            "status",
            "==",
            "published",
          ),
          ...(ludiWeekOnly ? [where("ludiWeekPublished", "==", true)] : []),
        ),
        (snapshot) => {
          onChange(
            snapshot.docs
              .map((currentDocument) =>
                mapPublication(
                  currentDocument.id,
                  currentDocument.data(),
                ),
              )
              .sort(
                (first, second) =>
                  first.matchweek -
                  second.matchweek,
              ),
          );
        },
        (error) => {
          console.error(
            "Errore listener Matchweek Awards pubblicati:",
            error,
          );
          onError?.(error);
        },
      );
    },

    async save(
      input:
        SaveMatchweekAwardsInput,
    ): Promise<void> {
      if (
        input.ludiWeekPublished &&
        (
          input.status !== "published" ||
          input.topFiveConfirmed !== true ||
          input.playerOfTheWeekConfirmed !== true ||
          !input.confirmedMvpPlayerId ||
          !input.confirmedMvpPlayer ||
          input.confirmedMvpPlayer.playerId !==
            input.confirmedMvpPlayerId ||
          input.confirmedTeamOfWeekPlayers.length !== 5 ||
          !input.confirmedTeamOfWeekPlayers.some(
            (player) =>
              player.playerId ===
              input.confirmedMvpPlayerId,
          ) ||
          !input.topFiveImageUrl ||
          !input.playerOfTheWeekImageUrl
        )
      ) {
        throw new Error(
          "La pubblicazione richiede Top Five confermata, Player of the Week scelto tra i cinque e le due immagini caricate.",
        );
      }

      const user = auth.currentUser;
      if (!user) throw new Error("Accedi nuovamente come amministratore.");
      const response = await fetch("/api/admin/matchweek-awards", {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` },
        body: JSON.stringify(input),
      });
      const result = await response.json() as { ok?: boolean; error?: string };
      if (!response.ok || result.ok !== true) {
        throw new Error(result.error || "Salvataggio dei premi non riuscito.");
      }
    },
  };