import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  where,
  type Unsubscribe,
} from "firebase/firestore";

import { db } from "@/src/lib/firebase";
import { MatchReportAdminApi } from "@/src/services/match/MatchReportAdminApi";

import {
  FirebaseFinalStageMatchRepository,
} from "@/src/services/final-stage/FirebaseFinalStageMatchRepository";


import type {
  MatchWizardData,
} from "@/src/types/MatchWizardData";

/*
 * ============================================================
 * STATUS
 * ============================================================
 */

export type CloudFinalStageMatchReportStatus =
  | "draft"
  | "published";

/*
 * ============================================================
 * CLOUD MATCH REPORT
 * ============================================================
 */

export type CloudFinalStageMatchReport = {
  matchId: string;

  /*
   * Opzionale solamente durante la migrazione dei report legacy.
   */
  seasonId?: string;

  status:
    CloudFinalStageMatchReportStatus;

  version: number;

  data:
    MatchWizardData;

  updatedAt?: unknown;
  publishedAt?: unknown;
};

/*
 * ============================================================
 * COLLECTION
 * ============================================================
 */

const COLLECTION_NAME =
  "finalStageMatchReports";

/*
 * ============================================================
 * DOCUMENT REF
 * ============================================================
 */

function getReportRef(
  matchId:
    string,
) {
  return doc(
    db,
    COLLECTION_NAME,
    String(
      matchId,
    ),
  );
}

type PublishedFinalStageReportSubscriber = {
  onChange:
    (
      reports:
        CloudFinalStageMatchReport[],
    ) => void;

  onError?:
    (
      error:
        Error,
    ) => void;
};

type PublishedFinalStageSeasonSubscription = {
  subscribers:
    Set<
      PublishedFinalStageReportSubscriber
    >;

  cache?:
    CloudFinalStageMatchReport[];

  unsubscribe?:
    Unsubscribe;
};

const publishedFinalStageReportSubscriptionsBySeason =
  new Map<
    string,
    PublishedFinalStageSeasonSubscription
  >();

function subscribeSharedPublishedFinalStageReportsBySeason(
  seasonId:
    string,

  subscriber:
    PublishedFinalStageReportSubscriber,
): Unsubscribe {
  const normalizedSeasonId =
    seasonId.trim();

  if (!normalizedSeasonId) {
    subscriber.onChange(
      [],
    );

    return () =>
      undefined;
  }

  let current =
    publishedFinalStageReportSubscriptionsBySeason.get(
      normalizedSeasonId,
    );

  if (!current) {
    current = {
      subscribers:
        new Set<
          PublishedFinalStageReportSubscriber
        >(),
    };

    publishedFinalStageReportSubscriptionsBySeason.set(
      normalizedSeasonId,
      current,
    );
  }

  current.subscribers.add(
    subscriber,
  );

  if (current.cache) {
    subscriber.onChange(
      current.cache,
    );
  }

  if (!current.unsubscribe) {
    current.unsubscribe =
      onSnapshot(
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
        ),

        (
          snapshot,
        ) => {
          const active =
            publishedFinalStageReportSubscriptionsBySeason.get(
              normalizedSeasonId,
            );

          if (!active) {
            return;
          }

          active.cache =
            snapshot.docs.map(
              (
                currentDocument,
              ) =>
                currentDocument.data() as
                  CloudFinalStageMatchReport,
            );

          for (
            const currentSubscriber of
              active.subscribers
          ) {
            currentSubscriber.onChange(
              active.cache,
            );
          }
        },

        (
          error,
        ) => {
          console.error(
            `Errore listener Final Stage Match Report pubblicati stagione ${normalizedSeasonId}:`,
            error,
          );

          const active =
            publishedFinalStageReportSubscriptionsBySeason.get(
              normalizedSeasonId,
            );

          for (
            const currentSubscriber of
              active?.subscribers ??
              []
          ) {
            currentSubscriber.onError?.(
              error,
            );
          }
        },
      );
  }

  return () => {
    const active =
      publishedFinalStageReportSubscriptionsBySeason.get(
        normalizedSeasonId,
      );

    if (!active) {
      return;
    }

    active.subscribers.delete(
      subscriber,
    );

    if (
      active.subscribers.size ===
      0
    ) {
      active.unsubscribe?.();

      publishedFinalStageReportSubscriptionsBySeason.delete(
        normalizedSeasonId,
      );
    }
  };
}

/*
 * ============================================================
 * REPOSITORY
 * ============================================================
 */

export const FirebaseFinalStageMatchReportRepository =
  {
    /*
     * ========================================================
     * SUBSCRIBE ALL
     * ========================================================
     */

    subscribeAll(
      onChange:
        (
          reports:
            CloudFinalStageMatchReport[],
        ) => void,

      onError?:
        (
          error:
            Error,
        ) => void,
    ): Unsubscribe {
      return onSnapshot(
        collection(
          db,
          COLLECTION_NAME,
        ),

        (
          snapshot,
        ) => {
          const reports =
            snapshot.docs.map(
              (
                currentDocument,
              ) =>
                currentDocument.data() as
                  CloudFinalStageMatchReport,
            );

          onChange(
            reports,
          );
        },

        (
          error,
        ) => {
          console.error(
            "Errore listener Final Stage Match Report:",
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
     * SUBSCRIBE PUBLISHED
     * ========================================================
     *
     * Listener utilizzabile anche dai visitatori non autenticati.
     * La query esplicita sullo status permette alle regole
     * Firestore di garantire che nessuna bozza venga esposta.
     * ========================================================
     */

    subscribePublished(
      onChange:
        (
          reports:
            CloudFinalStageMatchReport[],
        ) => void,

      onError?:
        (
          error:
            Error,
        ) => void,
    ): Unsubscribe {
      return onSnapshot(
        query(
          collection(
            db,
            COLLECTION_NAME,
          ),

          where(
            "status",
            "==",
            "published",
          ),
        ),

        (
          snapshot,
        ) => {
          onChange(
            snapshot.docs.map(
              (
                currentDocument,
              ) =>
                currentDocument.data() as
                  CloudFinalStageMatchReport,
            ),
          );
        },

        (
          error,
        ) => {
          console.error(
            "Errore listener Final Stage Match Report pubblicati:",
            error,
          );

          onError?.(
            error,
          );
        },
      );
    },

    subscribePublishedBySeason(
      seasonId:
        string,

      onChange:
        (
          reports:
            CloudFinalStageMatchReport[],
        ) => void,

      onError?:
        (
          error:
            Error,
        ) => void,
    ): Unsubscribe {
      return subscribeSharedPublishedFinalStageReportsBySeason(
        seasonId,
        {
          onChange,
          onError,
        },
      );
    },

    /*
     * ========================================================
     * GET ALL
     * ========================================================
     */

    async getAll(): Promise<
      CloudFinalStageMatchReport[]
    > {
      const snapshot =
        await getDocs(
          collection(
            db,
            COLLECTION_NAME,
          ),
        );

      return snapshot.docs.map(
        (
          currentDocument,
        ) =>
          currentDocument.data() as
            CloudFinalStageMatchReport,
      );
    },

    /*
     * ========================================================
     * GET PUBLISHED
     * ========================================================
     */

    async getPublished(): Promise<
      CloudFinalStageMatchReport[]
    > {
      const snapshot =
        await getDocs(
          query(
            collection(
              db,
              COLLECTION_NAME,
            ),

            where(
              "status",
              "==",
              "published",
            ),
          ),
        );

      return snapshot.docs.map(
        (
          currentDocument,
        ) =>
          currentDocument.data() as
            CloudFinalStageMatchReport,
      );
    },

    /*
     * ========================================================
     * GET BY MATCH ID
     * ========================================================
     */

    async getPublishedBySeason(
      seasonId:
        string,
    ): Promise<
      CloudFinalStageMatchReport[]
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

            where(
              "status",
              "==",
              "published",
            ),
          ),
        );

      return snapshot.docs.map(
        (
          currentDocument,
        ) =>
          currentDocument.data() as
            CloudFinalStageMatchReport,
      );
    },

    async getPublishedByMatchId(matchId: string): Promise<CloudFinalStageMatchReport | undefined> {
      if (!matchId.trim()) return undefined;
      const snapshot = await getDocs(query(collection(db, COLLECTION_NAME),
        where("matchId", "==", matchId.trim()), where("status", "==", "published")));
      return snapshot.docs[0]?.data() as CloudFinalStageMatchReport | undefined;
    },

    async getByMatchId(
      matchId:
        string,
    ): Promise<
      CloudFinalStageMatchReport |
      undefined
    > {
      const normalizedMatchId =
        String(
          matchId,
        ).trim();

      if (
        !normalizedMatchId
      ) {
        return undefined;
      }

      const snapshot =
        await getDoc(
          getReportRef(
            normalizedMatchId,
          ),
        );

      if (
        !snapshot.exists()
      ) {
        return undefined;
      }

      return snapshot.data() as
        CloudFinalStageMatchReport;
    },

    /*
     * ========================================================
     * SAVE DRAFT
     * ========================================================
     */

    async saveDraft(data: MatchWizardData): Promise<void> {
      await MatchReportAdminApi.saveDraft("final", data);
    },

    async publish(data: MatchWizardData): Promise<void> {
      const match = await FirebaseFinalStageMatchRepository.getById(data.matchId);
      if (!match) throw new Error("La partita delle fasi finali selezionata non esiste.");
      await MatchReportAdminApi.publish("final", match, data);
    },

    // Legacy non-atomic bulk merge is deliberately disabled.
    async mergePlayerReferences(input: { sourcePlayerId: string; targetPlayerId: string }): Promise<number> {
      void input;
      throw new Error("Utilizza l'unione giocatori amministrativa certificata.");
    },
  };
