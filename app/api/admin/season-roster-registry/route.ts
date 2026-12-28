import { assertSeasonPlayerWritesAvailable, SEASON_ARCHIVED_CODE, SEASON_ARCHIVED_MESSAGE } from "@/src/services/player/IndividualDeletionSeasonWriteGuard";
import { prepareShadowIndex, stageShadowIndex, shadowIndexEnabled } from "@/src/services/player/playerMergeShadowIndex";
import { assertPlayerMergeUnlocked, assertExistingRosterPlayers, PLAYER_MERGE_BUSY, PLAYER_MERGE_MISSING } from "@/src/services/player/playerMergeWriteGuard";
import { NextRequest, NextResponse } from "next/server";
import { FieldValue, type Transaction, type QueryDocumentSnapshot } from "firebase-admin/firestore";
import { resolveLineupIdentity, normalizeIdentityPart, mayCreateProfileOnTemporaryApproval, type IdentityCandidate } from "@/src/services/player/lineupGuestIdentity";
import { summarizeIdentityReports } from "@/src/services/player/lineupIdentityReportHistory";
import { buildStablePublicPlayerAlias } from "@/src/services/player/publicPlayerAlias";
import { createHash } from "node:crypto";
import { adminAuth, adminDb } from "@/src/lib/firebaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const reply = (body: object, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
const validId = (value: unknown): value is string => typeof value === "string" && /^[a-zA-Z0-9_-]{1,180}$/.test(value);
const roles = new Set(["Portiere", "Difensore", "Attaccante"]);
// FASE 6: abilitazione esplicita e separata della scrittura server.
// La Preview resta sempre in sola lettura; l'ambiente demo mantiene i test esistenti.
const inDemo = process.env.FIREBASE_ADMIN_PROJECT_ID === "demo-ludi-market-confirm" &&
  Boolean(process.env.FIRESTORE_EMULATOR_HOST) && Boolean(process.env.FIREBASE_AUTH_EMULATOR_HOST);
const inProduction =
  process.env.VERCEL_ENV === "production" &&
  process.env.LUDI_ROSTER_WRITES_ENABLED === "true" &&
  typeof process.env.LUDI_ROSTER_ALLOWED_PROJECT_ID === "string" &&
  process.env.LUDI_ROSTER_ALLOWED_PROJECT_ID.length > 0 &&
  process.env.LUDI_ROSTER_ALLOWED_PROJECT_ID !== "demo-ludi-market-confirm" &&
  process.env.FIREBASE_ADMIN_PROJECT_ID === process.env.LUDI_ROSTER_ALLOWED_PROJECT_ID &&
  !process.env.FIRESTORE_EMULATOR_HOST &&
  !process.env.FIREBASE_AUTH_EMULATOR_HOST;
const registryWritesAllowed = inDemo || inProduction;

type Input = { seasonId: string; playerId: string; teamId: string; role: string; shirtNumber?: number | null };
function parseInput(value: unknown): Input {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Iscrizione non valida.");
  const v = value as Record<string, unknown>;
  if (!validId(v.seasonId) || !validId(v.playerId) || !validId(v.teamId) || typeof v.role !== "string" || !roles.has(v.role))
    throw new Error("Campi iscrizione non validi.");
  if (v.shirtNumber !== undefined && v.shirtNumber !== null && (!Number.isInteger(v.shirtNumber) || (v.shirtNumber as number) < 0 || (v.shirtNumber as number) > 99))
    throw new Error("Numero maglia non valido.");
  return { seasonId: v.seasonId, playerId: v.playerId, teamId: v.teamId, role: v.role, shirtNumber: v.shirtNumber as number | null | undefined };
}
function registryId(seasonId: string, playerId: string) {
  return "sp_" + Buffer.from(JSON.stringify([seasonId, playerId]), "utf8").toString("base64url");
}
async function checkAdmin(request: NextRequest): Promise<boolean> {
  const token = request.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
  if (!token) return false;
  try {
    const user = await adminAuth.verifyIdToken(token, true);
    const admin = await adminDb.doc(`admins/${user.uid}`).get();
    return admin.exists && admin.get("active") === true;
  } catch { return false; }
}

async function createOne(input: Input): Promise<string> {
  const rosterRef = adminDb.collection("seasonPlayers").doc();
  const keyRef = adminDb.collection("seasonPlayerKeys").doc(registryId(input.seasonId, input.playerId));
  const seasonRef = adminDb.doc(`seasons/${input.seasonId}`);
  const teamRef = seasonRef.collection("teamEntries").doc(input.teamId);
  await adminDb.runTransaction(async tx => {
    await assertPlayerMergeUnlocked(adminDb, tx);
    await assertExistingRosterPlayers(adminDb, tx, [input.playerId]);
    await assertSeasonPlayerWritesAvailable(adminDb, tx, input.seasonId, [input.playerId]);
    const [season, team, key, existing, shirt] = await Promise.all([
      tx.get(seasonRef), tx.get(teamRef), tx.get(keyRef),
      tx.get(adminDb.collection("seasonPlayers").where("seasonId", "==", input.seasonId).where("playerId", "==", input.playerId).limit(1)),
      input.shirtNumber == null ? Promise.resolve(null) :
        tx.get(adminDb.collection("seasonPlayers").where("seasonId", "==", input.seasonId).where("teamId", "==", input.teamId).where("shirtNumber", "==", input.shirtNumber).where("status", "==", "active").limit(1)),
    ]);
    if (!season.exists || !["draft", "active"].includes(season.get("status")) || season.get("regularSeasonClosed") === true)
      throw new Error("Stagione non modificabile.");
    if (!team.exists || team.get("status") === "withdrawn" || team.get("status") === "completed")
      throw new Error("Squadra non iscritta o ritirata.");
    if (key.exists || !existing.empty) throw new Error("Giocatore già iscritto nella stagione.");
    if (shirt && !shirt.empty) throw new Error("Numero maglia già utilizzato.");
    const rosterData = {
      seasonId: input.seasonId, playerId: input.playerId, teamId: input.teamId,
      role: input.role, shirtNumber: input.shirtNumber ?? null, status: "active",
      createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
    };
    const keyData = { seasonId: input.seasonId, playerId: input.playerId, seasonPlayerId: rosterRef.id };
    const shadow = await prepareShadowIndex(adminDb, tx);
    stageShadowIndex(adminDb, tx, shadow, [{path: rosterRef.path, after: rosterData}, {path: keyRef.path, after: keyData}]);
    tx.create(rosterRef, rosterData);
    tx.create(keyRef, keyData);
  });
  return rosterRef.id;
}

// FASE 5E: una transazione, nessuna scrittura parziale.
// Limite conservativo: due documenti per giocatore, piu eventuali trasformazioni di timestamp.
const MAX_ATOMIC_IMPORT = 200;
async function createManyAtomic(inputs: Input[]): Promise<number> {
  if (inputs.length < 1 || inputs.length > MAX_ATOMIC_IMPORT)
    throw new Error(`Import atomico limitato a 1-${MAX_ATOMIC_IMPORT} iscrizioni.`);
  const seasonId = inputs[0].seasonId;
  if (inputs.some(x => x.seasonId !== seasonId))
    throw new Error("Tutte le iscrizioni devono appartenere alla stessa stagione.");

  const players = new Set<string>();
  const shirtNumbers = new Set<string>();
  for (const input of inputs) {
    if (players.has(input.playerId)) throw new Error("Iscrizioni duplicate nel file.");
    players.add(input.playerId);
    if (input.shirtNumber != null) {
      const shirtKey = JSON.stringify([input.teamId, input.shirtNumber]);
      if (shirtNumbers.has(shirtKey)) throw new Error("Numero maglia duplicato nel file.");
      shirtNumbers.add(shirtKey);
    }
  }

  const seasonRef = adminDb.doc(`seasons/${seasonId}`);
  const teamRefs = new Map([...new Set(inputs.map(x => x.teamId))].map(teamId =>
    [teamId, seasonRef.collection("teamEntries").doc(teamId)] as const));
  const rosterRefs = inputs.map(() => adminDb.collection("seasonPlayers").doc());
  const keyRefs = inputs.map(x => adminDb.collection("seasonPlayerKeys").doc(registryId(x.seasonId, x.playerId)));

  await adminDb.runTransaction(async tx => {
    await assertPlayerMergeUnlocked(adminDb, tx);
    // Tutte le letture precedono ogni scrittura, anche in caso di retry.
    await assertExistingRosterPlayers(adminDb, tx, inputs.map(x => x.playerId));
    await assertSeasonPlayerWritesAvailable(adminDb, tx, seasonId, inputs.map(x => x.playerId));
    const season = await tx.get(seasonRef);
    if (!season.exists || !["draft", "active"].includes(season.get("status")) || season.get("regularSeasonClosed") === true)
      throw new Error("Stagione non modificabile.");
    const teams = await Promise.all([...teamRefs.entries()].map(async ([teamId, ref]) =>
      [teamId, await tx.get(ref)] as const));
    for (const [teamId, snap] of teams) {
      if (!snap.exists || snap.get("status") === "withdrawn" || snap.get("status") === "completed" ||
          (snap.get("teamId") != null && snap.get("teamId") !== teamId))
        throw new Error("Squadra non iscritta o ritirata.");
    }
    const keys = await Promise.all(keyRefs.map(ref => tx.get(ref)));
    if (keys.some(snap => snap.exists)) throw new Error("Giocatore già iscritto nella stagione.");

    const existingPlayers = await Promise.all(inputs.map(x =>
      tx.get(adminDb.collection("seasonPlayers").where("seasonId", "==", seasonId)
        .where("playerId", "==", x.playerId).limit(1))));
    if (existingPlayers.some(snap => !snap.empty)) throw new Error("Giocatore già iscritto nella stagione.");

    const existingShirts = await Promise.all(inputs.map(x => x.shirtNumber == null
      ? Promise.resolve(null)
      : tx.get(adminDb.collection("seasonPlayers").where("seasonId", "==", seasonId)
        .where("teamId", "==", x.teamId).where("shirtNumber", "==", x.shirtNumber)
        .where("status", "==", "active").limit(1))));
    if (existingShirts.some(snap => snap && !snap.empty)) throw new Error("Numero maglia già utilizzato.");

    const rows = inputs.map((input, i) => ({
      rosterData: {
        seasonId: input.seasonId, playerId: input.playerId, teamId: input.teamId,
        role: input.role, shirtNumber: input.shirtNumber ?? null, status: "active",
        createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
      },
      keyData: { seasonId: input.seasonId, playerId: input.playerId, seasonPlayerId: rosterRefs[i].id },
    }));
    const shadow = await prepareShadowIndex(adminDb, tx);
    // Demo only: two rows per enrollment, never split an atomic import.
    if (shadow && rows.length > 75) throw new Error("SHADOW_IMPORT_LIMIT_75");
    stageShadowIndex(adminDb, tx, shadow, rows.flatMap((row, i) => [
      {path: rosterRefs[i].path, after: row.rosterData}, {path: keyRefs[i].path, after: row.keyData},
    ]));
    rows.forEach((row, i) => {
      tx.create(rosterRefs[i], row.rosterData);
      tx.create(keyRefs[i], row.keyData);
    });
  });
  return inputs.length;
}

async function removeOne(seasonPlayerId: string, expectedPlayerId: string): Promise<void> {
  const rosterRef = adminDb.doc(`seasonPlayers/${seasonPlayerId}`);
  await adminDb.runTransaction(async tx => {
    await assertPlayerMergeUnlocked(adminDb, tx);
    const roster = await tx.get(rosterRef);
    if (!roster.exists) throw new Error("Iscrizione non trovata.");
    const seasonId = roster.get("seasonId");
    const playerId = roster.get("playerId");
    if (playerId !== expectedPlayerId) throw new Error("Iscrizione modificata: aggiornare la pagina e ripetere l’operazione.");
    if (!validId(seasonId) || !validId(playerId)) throw new Error("Identità iscrizione non valida.");
    await assertSeasonPlayerWritesAvailable(adminDb, tx, seasonId, [playerId]);
    const seasonRef = adminDb.doc(`seasons/${seasonId}`);
    const keyRef = adminDb.doc(`seasonPlayerKeys/${registryId(seasonId, playerId)}`);
    const [season, key, transfers] = await Promise.all([
      tx.get(seasonRef), tx.get(keyRef),
      tx.get(adminDb.collection("seasonTransfers").where("seasonPlayerId", "==", seasonPlayerId).limit(1)),
    ]);
    // Senza un controllo completo di tabellini/statistiche, solo le bozze sono eliminabili.
    if (!season.exists || season.get("status") !== "draft") throw new Error("Rimozione consentita solo in stagione bozza.");
    if (season.get("regularSeasonClosed") === true || !transfers.empty || (Array.isArray(roster.get("transferHistory")) && roster.get("transferHistory").length > 0))
      throw new Error("Storico presente: eliminazione bloccata.");
    if (!key.exists || key.get("seasonPlayerId") !== seasonPlayerId || key.get("seasonId") !== seasonId || key.get("playerId") !== playerId)
      throw new Error("Registro non coerente.");
    const shadow = await prepareShadowIndex(adminDb, tx);
    stageShadowIndex(adminDb, tx, shadow, [{path: rosterRef.path, after: null}, {path: keyRef.path, after: null}]);
    tx.delete(rosterRef);
    tx.delete(keyRef);
  });
}


// Trasforma un ospite della formazione in tesserato stagionale con una sola transazione.
// La stessa autorizzazione fail-closed del registro protegge anche questa operazione.
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const idList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

type HistoryRow = { season: string; teams: string[]; status: string; appearances?: number; goals?: number };
type CandidateDetails = IdentityCandidate & { firstName: string; lastName: string; competition: string; photoUrl: string | null; history: HistoryRow[]; selectable: boolean };
class IdentityChoiceRequired extends Error {
  constructor(readonly candidates: CandidateDetails[]) {
    super("Verifica l'identità: seleziona un profilo esistente o registra un nuovo omonimo.");
  }
}
class IdentityPreview extends Error {
  constructor(readonly candidates: CandidateDetails[]) { super("Verifica preventiva dell'identità."); }
}
const textValue = (value: unknown) => typeof value === "string" ? value : "";
async function describeCandidates(tx: Transaction, players: QueryDocumentSnapshot[], candidates: IdentityCandidate[], competitionId: string): Promise<CandidateDetails[]> {
  return Promise.all(candidates.map(async candidate => {
    const player = players.find(doc => doc.id === candidate.id)!;
    const [memberships, imported, competition] = await Promise.all([
      tx.get(adminDb.collection("seasonPlayers").where("playerId", "==", candidate.id)),
      tx.get(adminDb.collection("historicalPlayerSeasonStats").where("playerId", "==", candidate.id)),
      validId(candidate.competitionId) ? tx.get(adminDb.doc(`competitions/${candidate.competitionId}`)) : Promise.resolve(null),
    ]);
    const history = await Promise.all(memberships.docs.map(async row => {
      const seasonId = row.get("seasonId");
      const teamIds = [...new Set([row.get("initialTeamId"), row.get("teamId"),
        ...(Array.isArray(row.get("transferHistory")) ? (row.get("transferHistory") as unknown[]).flatMap(item => [record(item).fromTeamId, record(item).toTeamId]) : [])].filter(validId))];
      const [season, ...teamDocs] = await Promise.all([
        validId(seasonId) ? tx.get(adminDb.doc(`seasons/${seasonId}`)) : Promise.resolve(null),
        ...teamIds.map(id => tx.get(adminDb.doc(`teams/${id}`))),
      ]);
      return {season: textValue(season?.get("name")) || textValue(seasonId),
        teams: teamIds.map((id, i) => textValue(teamDocs[i]?.get("aliasName")) || textValue(teamDocs[i]?.get("name")) || id),
        status: textValue(row.get("status"))};
    }));
    const live: HistoryRow[] = await Promise.all([...new Set(memberships.docs.map(row => row.get("seasonId")).filter(validId))].map(async seasonId => {
      const [season, regular, finals] = await Promise.all([
        tx.get(adminDb.doc(`seasons/${seasonId}`)),
        tx.get(adminDb.collection("matchReports").where("seasonId", "==", seasonId)),
        tx.get(adminDb.collection("finalStageMatchReports").where("seasonId", "==", seasonId)),
      ]);
      const stats = summarizeIdentityReports(candidate.id, [
        ...regular.docs.map(doc => ({id: `regular:${textValue(doc.get("matchId")) || doc.id}`, data: doc.data()})),
        ...finals.docs.map(doc => ({id: `final:${textValue(doc.get("matchId")) || doc.id}`, data: doc.data()})),
      ]);
      return {season: textValue(season.get("name")) || seasonId, teams: [], status: "Tabellini pubblicati (dati grezzi, non classifica ufficiale)", ...stats};
    }));
    const archived: HistoryRow[] = imported.docs.map(row => ({
      season: textValue(row.get("seasonName")) || textValue(row.get("seasonId")),
      teams: [textValue(row.get("teamName")) || textValue(row.get("teamId"))].filter(Boolean),
      status: "Archivio storico", appearances: Number(row.get("appearances") ?? 0), goals: Number(row.get("goals") ?? 0),
    }));
    return {...candidate, firstName: textValue(player.get("firstName")), lastName: textValue(player.get("lastName")),
      competition: textValue(competition?.get("name")) || candidate.competitionId,
      photoUrl: textValue(player.get("photoUrl")) || null,
      selectable: candidate.competitionId === competitionId,
      history: [...history, ...live, ...archived].sort((a,b) => b.season.localeCompare(a.season, "it"))};
  }));
}

async function registerLineupGuest(body: Record<string, unknown>, adminUid: string) {
  const temporaryOnly = body.action === "approve_lineup_guest";
  const { matchId, seasonId, teamId, side, guestId, expectedGuestName } = body;
  if (!validId(matchId) || !validId(seasonId) || !validId(teamId) || !validId(guestId) ||
      (side !== "home" && side !== "away") || typeof expectedGuestName !== "string")
    throw new Error("Identificativi della formazione non validi.");
  const matchRef = adminDb.collection("matches").doc(matchId as string);
  const lineupRef = adminDb.collection("matchLineups").doc(matchId as string);
  const requestRef = adminDb.collection("lineupRequests").doc(`${matchId}__${teamId}`);
  const seasonRef = adminDb.collection("seasons").doc(seasonId as string);
  const teamRef = seasonRef.collection("teamEntries").doc(teamId as string);
  const auditRef = adminDb.collection("lineupAdminEdits").doc();
  const freshPlayerRef = adminDb.collection("players").doc();
  const rosterRef = adminDb.collection("seasonPlayers").doc();
  let resultingPlayerId = "";
  await adminDb.runTransaction(async tx => {
    await assertPlayerMergeUnlocked(adminDb, tx);
    // Ogni lettura avviene prima delle scritture, inclusi i controlli di omonimia.
    const [match, lineup, request, season, team] = await Promise.all([
      tx.get(matchRef), tx.get(lineupRef), tx.get(requestRef), tx.get(seasonRef), tx.get(teamRef),
    ]);
    if (!match.exists || !lineup.exists || !season.exists || !team.exists)
      throw new Error("Partita, stagione, squadra o formazione non trovata.");
    if (match.get("seasonId") !== seasonId ||
        match.get(side === "home" ? "homeTeamId" : "awayTeamId") !== teamId)
      throw new Error("La squadra non corrisponde alla formazione.");
    if (!["draft", "active"].includes(season.get("status")) || season.get("regularSeasonClosed") === true)
      throw new Error("La stagione non è modificabile.");
    if (team.get("status") === "withdrawn" || team.get("status") === "completed")
      throw new Error("La squadra non è abilitata.");
    const oldSide = record(lineup.data()?.[side as string]);
    if (oldSide.teamId !== teamId) throw new Error("Formazione non disponibile per la squadra.");
    const oldGuests = Array.isArray(oldSide.guestPlayers) ? oldSide.guestPlayers.map(record) : [];
    const guest = oldGuests.find(g => g.id === guestId);
    if (!guest || guest.name !== expectedGuestName)
      throw new Error("Giocatore modificato da un altro amministratore: aggiorna la pagina.");
    if (body.expectedGuestIdentity !== undefined && body.expectedGuestIdentity !==
        JSON.stringify([guest.name, guest.firstName, guest.lastName, guest.birthYear, guest.role, guest.shirtNumber]))
      throw new Error("I dati del giocatore sono cambiati: ripeti la verifica dell'identità.");
    if (temporaryOnly && idList(oldSide.approvedGuestIds).includes(guestId)) return;
    const first = typeof guest.firstName === "string" ? guest.firstName.trim() : "";
    const last = typeof guest.lastName === "string" ? guest.lastName.trim() : "";
    const guestYear = guest.birthYear == null || guest.birthYear === "" ? null : guest.birthYear;
    const role = guest.role;
    const number = guest.shirtNumber;
    const currentYear = new Date().getFullYear();
    if (first.length < 2 || last.length < 2 || (!temporaryOnly && !roles.has(role as string)) ||
        (guestYear !== null && (typeof guestYear !== "number" || !Number.isInteger(guestYear) ||
          guestYear < 1900 || guestYear > currentYear)) ||
        (number != null && (typeof number !== "number" || !Number.isInteger(number) || number < 1 || number > 99)))
      throw new Error("Nome, cognome e ruolo sono obbligatori. Anno di nascita e numero di maglia sono facoltativi.");
    const competitionId = season.get("competitionId");
    if (!validId(competitionId)) throw new Error("Competizione della stagione non valida.");
    // Search all seasons of the selected competition only. Never return foreign profiles.
    const players = await tx.get(adminDb.collection("players").where("competitionId", "==", competitionId).select("competitionId", "firstName", "lastName", "photoUrl"));
    const sameName = players.docs.filter(doc =>
      normalizeIdentityPart(String(doc.get("firstName") ?? "")) === normalizeIdentityPart(first) &&
      normalizeIdentityPart(String(doc.get("lastName") ?? "")) === normalizeIdentityPart(last));
    const candidates = (await Promise.all(sameName.map(async doc => {
      const [profile, tombstone] = await Promise.all([
        tx.get(adminDb.collection("playerPrivateProfiles").doc(doc.id)),
        tx.get(adminDb.doc(`playerMergeTombstones/${doc.id}`)),
      ]);
      if (tombstone.exists) return null;
      const birthYear = profile.get("birthYear");
      return {id: doc.id, competitionId: textValue(doc.get("competitionId")), birthYear: typeof birthYear === "number" && Number.isInteger(birthYear) ? birthYear : null};
    }))).filter((candidate): candidate is IdentityCandidate => candidate !== null);
    // A tombstoned profile cannot be silently recreated under the same name.
    if (sameName.length && !candidates.length) throw new Error(PLAYER_MERGE_MISSING);
    // A preview never reaches any write, even if there are no candidates.
    if (body.identityPreview === true) throw new IdentityPreview(await describeCandidates(tx, sameName, candidates, competitionId));
    const resolution = resolveLineupIdentity(candidates, competitionId, guestYear as number | null, body.identity, currentYear);
    if (resolution.kind === "choose") throw new IdentityChoiceRequired(await describeCandidates(tx, sameName, candidates, competitionId));
    const year = resolution.birthYear;
    const existingPlayerId = resolution.kind === "existing" ? resolution.playerId : null;
    const playerId = existingPlayerId ?? freshPlayerRef.id;
    if ((await tx.get(adminDb.doc(`playerMergeTombstones/${playerId}`))).exists)
      throw new Error(PLAYER_MERGE_MISSING);
    await assertSeasonPlayerWritesAvailable(adminDb, tx, seasonId as string, [playerId]);
    const identityHash = createHash("sha256")
      .update(JSON.stringify([competitionId, normalizeIdentityPart(first), normalizeIdentityPart(last), year]))
      .digest("hex");
    const identityRef = adminDb.collection("playerIdentityKeys").doc(identityHash);
    const keyRef = adminDb.collection("seasonPlayerKeys").doc(registryId(seasonId as string, playerId));
    if (temporaryOnly) {
      // Approval preserves the temporary match ID. No seasonPlayers/key writes.
      // N18: for a president's web guest, even an explicitly confirmed homonym
      // remains match-only. Only register_lineup_guest can register a profile.
      // Keep the older explicit profile-registration path for non-web guests.
      const createProfile = mayCreateProfileOnTemporaryApproval(guest.id, resolution, body.identity);
      if (existingPlayerId) {
        const existingMemberships = await tx.get(adminDb.collection("seasonPlayers").where("seasonId", "==", seasonId).where("playerId", "==", existingPlayerId));
        if (existingMemberships.docs.some(row => row.get("status") === "active"))
          throw new Error("Giocatore già in una rosa attiva della stagione: usa la rosa o gestisci prima l'iscrizione.");
        const opposite = record(lineup.data()?.[side === "home" ? "away" : "home"]);
        if (idList(oldSide.playerIds).includes(existingPlayerId) || idList(opposite.playerIds).includes(existingPlayerId))
          throw new Error("Giocatore già presente nella formazione.");
      }
      if (createProfile && (await tx.get(identityRef)).exists)
        throw new Error("Identità già associata a un altro profilo: verifica l'archivio.");
      const changedAt = FieldValue.serverTimestamp();
      const approved = [...idList(oldSide.approvedGuestIds), guestId];
      const updatedGuests = oldGuests.map(g => g.id === guestId ? {...g, birthYear: year ?? guestYear} : g);
      const patch = {guestPlayers: updatedGuests, approvedGuestIds: approved, adminEditedAt: changedAt};
      const profile = {competitionId, firstName: first, lastName: last, nationality: "IT", publicProfileSlug: buildStablePublicPlayerAlias({playerId, firstName: first, lastName: last}), photoUrl: null, coverImageUrl: null, historicalImportSources: [], preferredFoot: null, baseRating: null, achievements: [], createdAt: changedAt, updatedAt: changedAt};
      const privateRef = adminDb.collection("playerPrivateProfiles").doc(playerId);
      const privateData = {birthYear: year, createdAt: changedAt, updatedAt: changedAt};
      const identityData = {competitionId, firstName: first, lastName: last, birthYear: year, playerId};
      const audit = {matchId, seasonId, teamId, side, adminUid, action: "approve_lineup_guest", guestId, guestName: expectedGuestName, playerId: existingPlayerId ?? (createProfile ? playerId : null), identityResolution: resolution.kind, source: "ludi-control", createdAt: changedAt};
      const shadow = await prepareShadowIndex(adminDb, tx);
      stageShadowIndex(adminDb, tx, shadow, [
        ...(createProfile ? [{path: freshPlayerRef.path, after: profile}, {path: privateRef.path, after: privateData}, {path: identityRef.path, after: identityData}] : []),
        {path: lineupRef.path, after: {...lineup.data(), [side as string]: {...oldSide, ...patch, lastModifiedAt: changedAt}, updatedAt: changedAt}},
        ...(request.exists ? [{path: requestRef.path, after: {...request.data(), ...patch, updatedAt: changedAt}}] : []),
        {path: auditRef.path, after: audit},
      ]);
      if (createProfile) { tx.create(freshPlayerRef, profile); tx.create(privateRef, privateData); tx.create(identityRef, identityData); }
      tx.update(lineupRef, {...Object.fromEntries(Object.entries({...patch, lastModifiedAt: changedAt}).map(([field, value]) => [`${side}.${field}`, value])), updatedAt: changedAt});
      if (request.exists) tx.update(requestRef, {...patch, updatedAt: changedAt});
      tx.set(auditRef, audit);
      resultingPlayerId = existingPlayerId ?? (createProfile ? playerId : "");
      return;
    }
    const [identityKey, registryKey, registered, shirts] = await Promise.all([
      tx.get(identityRef), tx.get(keyRef),
      tx.get(adminDb.collection("seasonPlayers").where("seasonId", "==", seasonId).where("playerId", "==", playerId).limit(2)),
      number == null ? Promise.resolve(null) : tx.get(adminDb.collection("seasonPlayers")
        .where("seasonId", "==", seasonId).where("teamId", "==", teamId)
        .where("shirtNumber", "==", number).where("status", "==", "active").limit(1)),
    ]);
    if (!existingPlayerId && identityKey.exists)
      throw new Error("Identità già associata a un altro profilo: verifica l'archivio.");
    if (registered.size > 1) throw new Error("Iscrizioni duplicate: verifica la rosa.");
    const existingRoster = registered.docs[0];
    if (existingRoster && (!existingPlayerId || existingRoster.get("teamId") !== teamId || existingRoster.get("status") !== "active"))
      throw new Error("Giocatore già iscritto, svincolato o appartenente a un'altra squadra. Gestisci prima la rosa stagionale.");
    if (registryKey.exists && (!existingRoster || registryKey.get("seasonPlayerId") !== existingRoster.id ||
      registryKey.get("seasonId") !== seasonId || registryKey.get("playerId") !== playerId))
      throw new Error("Registro iscrizioni non coerente: verifica la rosa.");
    if (!existingRoster && shirts && !shirts.empty) throw new Error("Numero maglia già utilizzato dalla squadra.");
    const seasonPlayerId = existingRoster?.id ?? rosterRef.id;
    // Un giocatore già approvato come ospite mantiene la presenza, ma il suo ID diventa quello ufficiale.
    const nextGuests = oldGuests.filter(g => g.id !== guestId);
    const nextApproved = idList(oldSide.approvedGuestIds).filter(id => id !== guestId);
    const nextPlayerIds = [...new Set([...idList(oldSide.playerIds).filter(id => id !== guestId), playerId])];
    const keeper = record(oldSide.goalkeeper);
    const isKeeper = oldSide.goalkeeperId === guestId || keeper.guestPlayerId === guestId;
    const changedAt = FieldValue.serverTimestamp();
    const status = nextPlayerIds.length + nextGuests.length >= 5 ? "published" : "needs_review";
    const playerData = {
      competitionId, firstName: first, lastName: last, nationality: "IT",
      ...(!existingPlayerId ? {publicProfileSlug: buildStablePublicPlayerAlias({playerId, firstName: first, lastName: last})} : {}),
      photoUrl: null, coverImageUrl: null, historicalImportSources: [],
      preferredFoot: null, baseRating: null, achievements: [], createdAt: changedAt, updatedAt: changedAt,
    };
    const privateRef = adminDb.collection("playerPrivateProfiles").doc(playerId);
    const privateData = {birthYear: year, createdAt: changedAt, updatedAt: changedAt};
    const identityData = {competitionId, firstName: first, lastName: last, birthYear: year, playerId};
    const rosterData = {seasonId, playerId, teamId, role, shirtNumber: number ?? null, status: "active", createdAt: changedAt, updatedAt: changedAt};
    const keyData = {seasonId, playerId, seasonPlayerId};
    const sideData = {
      guestPlayers: nextGuests, approvedGuestIds: nextApproved, playerIds: nextPlayerIds,
      status, ...(isKeeper ? {goalkeeperId: playerId, goalkeeper: {kind: "roster", playerId}} : {}),
      adminEditedAt: changedAt, lastModifiedAt: changedAt,
    };
    const requestData = {
      guestPlayers: nextGuests, approvedGuestIds: nextApproved, playerIds: nextPlayerIds,
      status, ...(isKeeper ? {goalkeeperId: playerId, goalkeeper: {kind: "roster", playerId}} : {}),
      adminEditedAt: changedAt, updatedAt: changedAt,
    };
    const auditData = {
      matchId, seasonId, teamId, side, adminUid, action: "register_lineup_guest",
      guestId, guestName: expectedGuestName, playerId, seasonPlayerId, identityResolution: resolution.kind,
      source: "ludi-control", createdAt: changedAt,
    };
    const shadow = await prepareShadowIndex(adminDb, tx);
    stageShadowIndex(adminDb, tx, shadow, [
      ...(!existingPlayerId ? [{path: freshPlayerRef.path, after: playerData}, {path: privateRef.path, after: privateData}, {path: identityRef.path, after: identityData}] : []),
      ...(!existingRoster ? [{path: rosterRef.path, after: rosterData}] : []),
      ...(!registryKey.exists ? [{path: keyRef.path, after: keyData}] : []),
      {path: lineupRef.path, after: {...lineup.data(), [side as string]: {...oldSide, ...sideData}, updatedAt: changedAt}},
      ...(request.exists ? [{path: requestRef.path, after: {...request.data(), ...requestData,
        ...(isKeeper ? {goalkeeper: {...record(request.get("goalkeeper")),  ...record(requestData.goalkeeper)}} : {})}}] : []),
      {path: auditRef.path, after: auditData},
    ]);
    if (!existingPlayerId) {
      tx.create(freshPlayerRef, playerData);
      tx.create(privateRef, privateData);
      tx.create(identityRef, identityData);
    }
    if (!existingRoster) tx.create(rosterRef, rosterData);
    if (!registryKey.exists) tx.create(keyRef, keyData);
    tx.update(lineupRef, {
      ...Object.fromEntries(Object.entries(sideData).map(([field, value]) => [`${side}.${field}`, value])),
      updatedAt: changedAt,
    });
    if (request.exists) tx.set(requestRef, requestData, { merge: true });
    tx.set(auditRef, auditData);
    resultingPlayerId = playerId;
  }, body.identityPreview === true ? { readOnly: true } : undefined);
  return resultingPlayerId;
}

export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    const raw: unknown = await request.json();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error();
    body = raw as Record<string, unknown>;
  } catch { return reply({ error: "Richiesta JSON non valida." }, 400); }
  // Only the explicit, authenticated identity lookup is allowed in read-only environments.
  // registerLineupGuest throws IdentityPreview before any mutation (including no matches).
  const identityLookup = body.identityPreview === true &&
    (body.action === "register_lineup_guest" || body.action === "approve_lineup_guest");
  const writesAllowed = registryWritesAllowed || shadowIndexEnabled(adminDb);
  if (!identityLookup && !writesAllowed)
    return reply({ error: "Registro server non abilitato per questo ambiente." }, 403);
  if (!(await checkAdmin(request))) return reply({ error: "Amministratore non autorizzato." }, 403);
  try {
    if (body.action === "register_lineup_guest" || body.action === "approve_lineup_guest") {
      const token = request.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1] ?? "";
      const uid = (await adminAuth.verifyIdToken(token, true)).uid;
      const playerId = await registerLineupGuest(body, uid);
      return reply({ ok: true, playerId });
    }
    if (body.action === "create") {
      const seasonPlayerId = await createOne(parseInput(body.input));
      return reply({ ok: true, seasonPlayerId });
    }
    if (body.action === "createMany") {
      if (!Array.isArray(body.inputs) || body.inputs.length < 1 || body.inputs.length > MAX_ATOMIC_IMPORT)
        return reply({ error: `Import atomico limitato a 1-${MAX_ATOMIC_IMPORT} iscrizioni.` }, 400);
      const inputs = body.inputs.map(parseInput);
      const completed = await createManyAtomic(inputs);
      return reply({ ok: true, completed });
    }
    if (body.action === "remove") {
      if (!validId(body.seasonPlayerId) || !validId(body.expectedPlayerId)) return reply({ error: "Iscrizione o identità giocatore non valida. Aggiornare la pagina." }, 400);
      await removeOne(body.seasonPlayerId, body.expectedPlayerId);
      return reply({ ok: true });
    }
    return reply({ error: "Operazione non riconosciuta." }, 400);
  } catch (err) {
    if (err instanceof IdentityPreview) return reply({ok: true, code: "IDENTITY_PREVIEW", candidates: err.candidates, writesAllowed}, 200);
    if (err instanceof IdentityChoiceRequired) return reply({code: "IDENTITY_CHOICE_REQUIRED", error: err.message, candidates: err.candidates, writesAllowed}, 409);
    console.error("Roster registry operation refused:", err);
    const code = err instanceof Error ? err.message : "Operazione negata.";
    return reply({ error: code === PLAYER_MERGE_BUSY ? "Unione o ripristino in corso. Riprovare dopo la conclusione." :
      code === PLAYER_MERGE_MISSING ? "Profilo giocatore non disponibile. Aggiornare la pagina." :
      code === SEASON_ARCHIVED_CODE ? SEASON_ARCHIVED_MESSAGE : code }, 409);
  }
}
