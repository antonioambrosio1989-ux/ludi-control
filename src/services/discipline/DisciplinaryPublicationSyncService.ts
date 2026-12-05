import { FirebaseDisciplinaryRepository } from "@/src/services/discipline/FirebaseDisciplinaryRepository";
import { createDisciplinaryPublicationSyncService } from "./disciplinaryPublicationSyncCore";

export const DisciplinaryPublicationSyncService = createDisciplinaryPublicationSyncService(FirebaseDisciplinaryRepository);
