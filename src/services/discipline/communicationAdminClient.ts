"use client";
import { auth } from "@/src/lib/firebase";
import { COMMUNICATION_DEMO_PROJECT } from "./communicationDemoContract";
import { createCommunicationDemoClient } from "./communicationDemoClient";
import { productionOperationalClientEnabled } from "../operations/productionOperationalEnvironment";

export const communicationAdminClient = createCommunicationDemoClient({
  enabled: (process.env.NODE_ENV === "development" && process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID === COMMUNICATION_DEMO_PROJECT &&
    process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATORS === "true") ||
    productionOperationalClientEnabled(process.env.NODE_ENV, process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID, process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATORS),
  getIdToken: async () => await auth.currentUser?.getIdToken() ?? null,
  transport: (path, init) => fetch(path, init),
});
