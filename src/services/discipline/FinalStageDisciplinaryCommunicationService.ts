import { FirebaseDisciplinaryRepository } from "./FirebaseDisciplinaryRepository";
import { createFinalStageDisciplinaryCommunicationService } from "./finalStageDisciplineCore";
export type { GenerateFinalStageCommunicationInput, GenerateFinalStageCommunicationResult } from "./finalStageDisciplineCore";

export const FinalStageDisciplinaryCommunicationService = createFinalStageDisciplinaryCommunicationService(FirebaseDisciplinaryRepository);
