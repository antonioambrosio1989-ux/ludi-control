import { FirebaseDisciplinaryRepository } from "./FirebaseDisciplinaryRepository";
import { createDisciplinarySuspensionService } from "./disciplinarySuspensionCore";
export type { ServeMatchweekSuspensionsResult } from "./disciplinarySuspensionCore";

export const DisciplinarySuspensionService = createDisciplinarySuspensionService(FirebaseDisciplinaryRepository);
