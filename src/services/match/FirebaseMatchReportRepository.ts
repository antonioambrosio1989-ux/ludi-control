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

import { FirebaseMatchRepository } from "@/src/services/match/FirebaseMatchRepository";

import type { MatchWizardData } from "@/src/types/MatchWizardData";

export type CloudMatchReportStatus =
  | "draft"
  | "published";

export type CloudMatchReport = {
  matchId: string;

  /*
   * Presente su tutti i nuovi report.
   * Rimane opzionale nel tipo durante la migrazione dei documenti legacy.
   */
  seasonId?: string;
  status: CloudMatchReportStatus;
  version: number;
  data: MatchWizardData;
  updatedAt?: unknown;
  publishedAt?: unknown;
};

const COLLECTION_NAME = "matchReports";

type PublishedReportSubscriber = {
  onChange: (
    reports: CloudMatchReport[],
  ) => void;
  onError?: (
    error: Error,
  ) => void;
};

const publishedReportSubscribers =
  new Set<PublishedReportSubscriber>();

let publishedReportsCache:
  CloudMatchReport[] | undefined;

let publishedReportsUnsubscribe:
  Unsubscribe | undefined;


type PublishedSeasonReportSubscription = {
  subscribers:
    Set<PublishedReportSubscriber>;
  cache?:
    CloudMatchReport[];
  unsubscribe?:
    Unsubscribe;
};

const publishedReportSubscriptionsBySeason =
  new Map<
    string,
    PublishedSeasonReportSubscription
  >();

function subscribeSharedPublishedReports(
  subscriber:
    PublishedReportSubscriber,
): Unsubscribe {
  publishedReportSubscribers.add(
    subscriber,
  );

  if (
    publishedReportsCache
  ) {
    subscriber.onChange(
      publishedReportsCache,
    );
  }

  if (
    !publishedReportsUnsubscribe
  ) {
    publishedReportsUnsubscribe =
      onSnapshot(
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
        (snapshot) => {
          publishedReportsCache =
            snapshot.docs.map(
              (
                currentDocument,
              ) =>
                currentDocument.data() as
                  CloudMatchReport,
            );

          for (
            const currentSubscriber of
              publishedReportSubscribers
          ) {
            currentSubscriber.onChange(
              publishedReportsCache,
            );
          }
        },
        (error) => {
          console.error(
            "Errore listener Match Report pubblicati:",
            error,
          );

          for (
            const currentSubscriber of
              publishedReportSubscribers
          ) {
            currentSubscriber.onError?.(
              error,
            );
          }
        },
      );
  }

  return () => {
    publishedReportSubscribers.delete(
      subscriber,
    );

    if (
      publishedReportSubscribers.size ===
        0 &&
      publishedReportsUnsubscribe
    ) {
      publishedReportsUnsubscribe();
      publishedReportsUnsubscribe =
        undefined;
      publishedReportsCache =
        undefined;
    }
  };
}

function subscribeSharedPublishedReportsBySeason(
  seasonId: string,
  subscriber:
    PublishedReportSubscriber,
): Unsubscribe {
  const normalizedSeasonId =
    seasonId.trim();

  if (!normalizedSeasonId) {
    subscriber.onChange([]);
    return () => undefined;
  }

  let current =
    publishedReportSubscriptionsBySeason.get(
      normalizedSeasonId,
    );

  if (!current) {
    current = {
      subscribers:
        new Set<PublishedReportSubscriber>(),
    };

    publishedReportSubscriptionsBySeason.set(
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
        (snapshot) => {
          const active =
            publishedReportSubscriptionsBySeason.get(
              normalizedSeasonId,
            );

          if (!active) {
            return;
          }

          active.cache =
            snapshot.docs.map(
              (currentDocument) =>
                currentDocument.data() as
                  CloudMatchReport,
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
        (error) => {
          console.error(
            `Errore listener Match Report pubblicati stagione ${normalizedSeasonId}:`,
            error,
          );

          const active =
            publishedReportSubscriptionsBySeason.get(
              normalizedSeasonId,
            );

          for (
            const currentSubscriber of
              active?.subscribers ?? []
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
      publishedReportSubscriptionsBySeason.get(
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
      publishedReportSubscriptionsBySeason.delete(
        normalizedSeasonId,
      );
    }
  };
}

function getReportRef(
  matchId: string,
) {
  return doc(
    db,
    COLLECTION_NAME,
    String(matchId),
  );
}

export const FirebaseMatchReportRepository = {
  subscribeAll(
    onChange: (
      reports: CloudMatchReport[],
    ) => void,

    onError?: (
      error: Error,
    ) => void,
  ): Unsubscribe {
    return onSnapshot(
      collection(
        db,
        COLLECTION_NAME,
      ),

      (snapshot) => {
        const reports =
          snapshot.docs.map(
            (currentDocument) =>
              currentDocument.data() as CloudMatchReport,
          );

        onChange(reports);
      },

      (error) => {
        console.error(
          "Errore listener Match Report:",
          error,
        );

        onError?.(error);
      },
    );
  },

  subscribePublished(
    onChange: (
      reports:
        CloudMatchReport[],
    ) => void,

    onError?: (
      error:
        Error,
    ) => void,
  ): Unsubscribe {
    return subscribeSharedPublishedReports({
      onChange,
      onError,
    });
  },

  subscribePublishedBySeason(
    seasonId: string,

    onChange: (
      reports:
        CloudMatchReport[],
    ) => void,

    onError?: (
      error:
        Error,
    ) => void,
  ): Unsubscribe {
    return subscribeSharedPublishedReportsBySeason(
      seasonId,
      {
        onChange,
        onError,
      },
    );
  },

  async getAll(): Promise<
    CloudMatchReport[]
  > {
    const snapshot =
      await getDocs(
        collection(
          db,
          COLLECTION_NAME,
        ),
      );

    return snapshot.docs.map(
      (currentDocument) =>
        currentDocument.data() as CloudMatchReport,
    );
  },

  async getPublished(): Promise<
  CloudMatchReport[]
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
    (currentDocument) =>
      currentDocument.data() as CloudMatchReport,
  );
},

  subscribePublishedByMatchId(
    matchId: string,
    onChange: (report: CloudMatchReport | undefined) => void,
    onError?: (error: Error) => void,
  ): Unsubscribe {
    return onSnapshot(query(
      collection(db, COLLECTION_NAME),
      where("matchId", "==", matchId),
      where("status", "==", "published"),
    ), (snapshot) => {
      onChange(snapshot.docs[0]?.data() as CloudMatchReport | undefined);
    }, onError);
  },

  async getPublishedByMatchId(matchId: string): Promise<CloudMatchReport | undefined> {
    if (!matchId.trim()) return undefined;
    const snapshot = await getDocs(query(collection(db, COLLECTION_NAME),
      where("matchId", "==", matchId.trim()), where("status", "==", "published")));
    return snapshot.docs[0]?.data() as CloudMatchReport | undefined;
  },

  async getPublishedBySeason(
    seasonId: string,
  ): Promise<
    CloudMatchReport[]
  > {
    const normalizedSeasonId =
      seasonId.trim();

    if (!normalizedSeasonId) {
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
      (currentDocument) =>
        currentDocument.data() as
          CloudMatchReport,
    );
  },

  async getByMatchId(
    matchId: string,
  ): Promise<
    CloudMatchReport | undefined
  > {
    const snapshot =
      await getDoc(
        getReportRef(
          matchId,
        ),
      );

    if (!snapshot.exists()) {
      return undefined;
    }

    return snapshot.data() as CloudMatchReport;
  },

  /** The selected MVP identity is captured when the upload panel opens. */
  async setPublishedMvpPhoto(matchId: string, photoUrl: string, expectedMvpPlayerId: string, expectedVersion: number): Promise<void> {
    await MatchReportAdminApi.setMvpPhoto(matchId, photoUrl, expectedMvpPlayerId, expectedVersion);
  },

  async saveDraft(data: MatchWizardData): Promise<void> {
    await MatchReportAdminApi.saveDraft("regular", data);
  },

  async publish(data: MatchWizardData): Promise<void> {
    const match = await FirebaseMatchRepository.getById(data.matchId);
    if (!match) throw new Error("La partita selezionata non esiste.");
    await MatchReportAdminApi.publish("regular", match, data);
  },

  // Legacy non-atomic bulk merge is deliberately disabled.
  async mergePlayerReferences(input: { sourcePlayerId: string; targetPlayerId: string }): Promise<number> {
    void input;
    throw new Error("Utilizza l'unione giocatori amministrativa certificata.");
  },
};
