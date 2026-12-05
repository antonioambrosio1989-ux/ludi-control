import {
  doc,
  getDoc,
} from "firebase/firestore";

import {
  db,
} from "@/src/lib/firebase";

import type {
  FinalStageOfficialCommunication,
} from "@/src/types/FinalStageOfficialCommunication";

const COLLECTION_NAME =
  "finalStageOfficialCommunications";

function documentId({
  seasonId,
  finalStageWeek,
}: {
  seasonId:
    string;
  finalStageWeek:
    number;
}) {
  return `${seasonId}-fs${finalStageWeek}`;
}

export const FirebaseFinalStageOfficialCommunicationRepository =
  {
    async getBySeasonAndWeek({
      seasonId,
      finalStageWeek,
    }: {
      seasonId:
        string;
      finalStageWeek:
        number;
    }): Promise<
      FinalStageOfficialCommunication |
      undefined
    > {
      const snapshot =
        await getDoc(
          doc(
            db,
            COLLECTION_NAME,
            documentId({
              seasonId,
              finalStageWeek,
            }),
          ),
        );

      if (
        !snapshot.exists()
      ) {
        return undefined;
      }

      return snapshot.data() as
        FinalStageOfficialCommunication;
    },

    async saveDraft(communication: FinalStageOfficialCommunication): Promise<string> {
      void communication;
      throw new Error("COMM_API_VERSION_REQUIRED");
    },
    async publish(communication: FinalStageOfficialCommunication): Promise<void> {
      void communication;
      throw new Error("COMM_API_VERSION_REQUIRED");
    },
    async unpublish(target: { seasonId: string; finalStageWeek: number }): Promise<void> {
      void target;
      throw new Error("COMM_API_VERSION_REQUIRED");
    },
  };
