// Run from ludi-control: node --experimental-strip-types --env-file=.env.local scripts/audit-player-cleanup-e2.mjs league-one
// Explicit read-only production audit: no document writes, no token/credentials printed.
import { initializeApp, cert, deleteApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { buildPlayerCleanupAudit, E2_COLLECTIONS } from "../src/services/player/PlayerCleanupReadModel.ts";
import { readPlayerCleanupInventory } from "../src/server/player/PlayerCleanupAuditServer.ts";
import fs from "node:fs";
import path from "node:path";
const competitionId = process.argv[2] ?? "league-one";
if (!/^[A-Za-z0-9_-]{1,128}$/.test(competitionId)) throw Error("Competition ID not valid");
if (process.env.FIRESTORE_EMULATOR_HOST || process.env.FIREBASE_AUTH_EMULATOR_HOST ||
    process.env.FIREBASE_ADMIN_PROJECT_ID !== "ludi-os") throw Error("Expected named production project ludi-os; audit only");
const app = initializeApp({credential:cert({projectId:process.env.FIREBASE_ADMIN_PROJECT_ID,
  clientEmail:process.env.FIREBASE_ADMIN_CLIENT_EMAIL,
  privateKey:process.env.FIREBASE_ADMIN_PRIVATE_KEY?.replace(/\\n/g,"\n")})});
try {
  const db = getFirestore(app,"default");
  const comp = await db.collection("competitions").doc(competitionId).get();
  if (!comp.exists) throw Error("Competition not found");
  const {inventory, documentsRead} = await readPlayerCleanupInventory(db,E2_COLLECTIONS);
  const audit = buildPlayerCleanupAudit(inventory,competitionId);
  // Only print aggregate counts, no names or private data. Detailed evidence is local.
  const output = path.join(process.env.USERPROFILE ?? process.cwd(),"Downloads",
    "LUDI_PLAYER_CLEANUP_E2_" + competitionId + "_" + new Date().toISOString().replace(/[:.]/g,"-") + ".json");
  fs.mkdirSync(path.dirname(output),{recursive:true});
  fs.writeFileSync(output,JSON.stringify({...audit,documentsRead,consistentSnapshot:false},null,2),{flag:"wx"});
  console.log(JSON.stringify({competitionId,maxAppearances:audit.maxAppearances,...audit.counts,documentsRead,output},null,2));
  console.log("E2 AUDIT COMPLETATO - SOLA LETTURA - NESSUNA ELIMINAZIONE AUTORIZZATA");
} finally { await deleteApp(app); }
