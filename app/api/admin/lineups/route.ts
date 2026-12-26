import { assertLineupSeasonReferencesAvailable } from "@/src/services/player/IndividualDeletionLineupWriteGuard";
import { SEASON_ARCHIVED_CODE, SEASON_ARCHIVED_MESSAGE } from "@/src/services/player/IndividualDeletionSeasonWriteGuard";
import { NextRequest, NextResponse } from "next/server";
import { FieldValue, type DocumentData, type DocumentReference, type Transaction } from "firebase-admin/firestore";
import { createHash } from "node:crypto";
import { adminAuth, adminDb } from "@/src/lib/firebaseAdmin";

import { assertPlayerMergeUnlocked, assertExistingRosterPlayers, PLAYER_MERGE_BUSY, PLAYER_MERGE_MISSING } from "@/src/services/player/playerMergeWriteGuard";

import { prepareShadowIndex, stageShadowIndex } from "@/src/services/player/playerMergeShadowIndex";

export const runtime = "nodejs";

type Side = "home" | "away";
const validId = (value: unknown): value is string => typeof value === "string" && /^[a-zA-Z0-9_-]{1,160}$/.test(value);
const asRecord = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const stringIds = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
const sameSet = (a: string[], b: string[]) =>
  a.length === b.length && a.every((id) => b.includes(id));
const IDENTITY_VERIFICATION_REQUIRED = "Verifica identità richiesta: aggiorna la pagina e usa il nuovo percorso di approvazione.";
const errorResponse = (message: string, status: number) =>
  NextResponse.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });

// I11: use identical payloads for the real writes and their diagnostic post-images.
// This helper is scoped to the four lineup operations below.
function lineupWrites(tx: Transaction, before: Map<string, DocumentData | undefined>) {
  const operations: Array<{ref: DocumentReference; data: DocumentData; mode: "update" | "merge" | "set"}> = [];
  const plain = (value: unknown): value is DocumentData => !!value && typeof value === "object" &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
  function merge(old: DocumentData, patch: DocumentData): DocumentData {
    const result = {...old};
    for (const [key, value] of Object.entries(patch)) {
      result[key] = plain(value) && Object.keys(value).length && plain(old[key]) ? merge(old[key], value) : value;
    }
    return result;
  }
  function postImage(old: DocumentData, data: DocumentData, mode: "update" | "merge" | "set"): DocumentData {
    if (mode === "set") return data;
    if (mode === "merge") return merge(old, data);
    const result = {...old};
    for (const [key, value] of Object.entries(data)) {
      const parts = key.split(".");
      if (parts.length === 1) result[key] = value;
      else if (parts.length === 2 && (parts[0] === "home" || parts[0] === "away")) {
        result[parts[0]] = {...asRecord(result[parts[0]]), [parts[1]]: value};
      } else throw new Error("SHADOW_UNSUPPORTED_LINEUP_FIELD");
    }
    return result;
  }
  return {
    update(ref: DocumentReference, data: DocumentData) { operations.push({ref, data, mode: "update"}); },
    set(ref: DocumentReference, data: DocumentData, options?: {merge: true}) {
      operations.push({ref, data, mode: options?.merge ? "merge" : "set"});
    },
    async commit() {
      const shadow = await prepareShadowIndex(adminDb, tx);
      if (shadow) stageShadowIndex(adminDb, tx, shadow, operations.map(({ref, data, mode}) => ({
        path: ref.path, after: postImage(before.get(ref.path) ?? {}, data, mode),
      })));
      for (const {ref, data, mode} of operations) {
        if (mode === "update") tx.update(ref, data);
        else if (mode === "merge") tx.set(ref, data, {merge: true});
        else tx.set(ref, data);
      }
    },
  };
}

export async function POST(request: NextRequest) {
  try {
    const bearer = request.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
    if (!bearer) return errorResponse("Autenticazione richiesta.", 401);
    let uid: string;
    try {
      uid = (await adminAuth.verifyIdToken(bearer, true)).uid;
    } catch {
      return errorResponse("Sessione non valida o scaduta.", 401);
    }
    const admin = await adminDb.collection("admins").doc(uid).get();
    if (!admin.exists || admin.data()?.active !== true) return errorResponse("Permessi amministrativi insufficienti.", 403);

    let body: Record<string, unknown>;
    try { body = asRecord(await request.json()); }
    catch { return errorResponse("Richiesta JSON non valida.", 400); }
    if (body.action === "approve_guest") {
      const { matchId, seasonId, teamId, side, guestId, expectedGuestName } = body;
      if (!validId(matchId) || !validId(seasonId) || !validId(teamId) ||
          (side !== "home" && side !== "away") || !validId(guestId) ||
          typeof expectedGuestName !== "string") {
        return errorResponse("Dati approvazione non validi.", 400);
      }
      const matchRef = adminDb.collection("matches").doc(matchId);
      const lineupRef = adminDb.collection("matchLineups").doc(matchId);
      const requestRef = adminDb.collection("lineupRequests").doc(`${matchId}__${teamId}`);
      const auditRef = adminDb.collection("lineupAdminEdits").doc();
      await adminDb.runTransaction(async (tx) => {
        await assertPlayerMergeUnlocked(adminDb, tx);
        const [matchSnap, lineupSnap, requestSnap] = await Promise.all([
          tx.get(matchRef), tx.get(lineupRef), tx.get(requestRef),
        ]);
        if (!matchSnap.exists || !lineupSnap.exists) throw new Error("Partita o formazione non trovata.");
        const match = matchSnap.data() ?? {};
        if (match.seasonId !== seasonId || match[side === "home" ? "homeTeamId" : "awayTeamId"] !== teamId)
          throw new Error("Squadra o stagione non associata alla partita.");
        const oldSide = asRecord(lineupSnap.data()?.[side]);
        if (oldSide.teamId !== teamId) throw new Error("Formazione della squadra non disponibile.");
        const oldGuests = Array.isArray(oldSide.guestPlayers) ? oldSide.guestPlayers.map(asRecord) : [];
        const original = oldGuests.find((guest) => guest.id === guestId);
        if (!original || original.name !== expectedGuestName)
          throw new Error("Giocatore cambiato da un altro amministratore: aggiorna la schermata.");
        await assertLineupSeasonReferencesAvailable(adminDb, tx, seasonId, { guestPlayers: [original] });
        const previousApproved = stringIds(oldSide.approvedGuestIds);
        if (previousApproved.includes(guestId)) return;
        if (typeof original.firstName === "string" && original.firstName.trim() && typeof original.lastName === "string" && original.lastName.trim())
          throw new Error(IDENTITY_VERIFICATION_REQUIRED);
        const nextApproved = [...previousApproved, guestId];
        const writes = lineupWrites(tx, new Map([[lineupRef.path, lineupSnap.data()], [requestRef.path, requestSnap.data()]]));
        const changedAt = FieldValue.serverTimestamp();
        writes.update(lineupRef, {
          [`${side}.approvedGuestIds`]: nextApproved,
          [`${side}.adminEditedAt`]: changedAt,
          [`${side}.lastModifiedAt`]: changedAt,
          updatedAt: changedAt,
        });
        if (requestSnap.exists) writes.update(requestRef, {
          approvedGuestIds: nextApproved,
          adminEditedAt: changedAt,
          updatedAt: changedAt,
        });
        writes.set(auditRef, {
          matchId, seasonId, teamId, side, adminUid: uid,
          action: "approve_guest", guestId,
          guestName: expectedGuestName,
          source: "ludi-control", createdAt: changedAt,
        });
        await writes.commit();
      });
      return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
    }
    if (body.action === "rename_guest") {
      const { matchId, seasonId, teamId, side, guestId, expectedGuestName, lastName, firstName, birthYear, role, shirtNumber } = body;
      if (!validId(matchId) || !validId(seasonId) || !validId(teamId) ||
          (side !== "home" && side !== "away") || !validId(guestId) ||
          typeof expectedGuestName !== "string" || typeof lastName !== "string" ||
          typeof firstName !== "string") return errorResponse("Dati giocatore non validi.", 400);
      const validNamePart = (value: string) => value.length <= 100 &&
        /^[\p{L}\p{M}'’ .-]*$/u.test(value);
      const cleanLastName = lastName.trim().replace(/\s+/g, " ");
      const cleanFirstName = firstName.trim().replace(/\s+/g, " ");
      if (!cleanLastName || !validNamePart(cleanLastName) || !validNamePart(cleanFirstName))
        return errorResponse("Cognome o nome non valido.", 400);
      const titleCase = (value: string) => value.toLocaleLowerCase("it")
        .replace(/(^|[\s'’.-])([\p{L}])/gu, (_, boundary: string, letter: string) =>
          boundary + letter.toLocaleUpperCase("it"));
       const cleanedBirthYear = birthYear === undefined || birthYear === null || birthYear === "" ? null : Number(birthYear);
       const cleanedShirtNumber = shirtNumber === undefined || shirtNumber === null || shirtNumber === "" ? null : Number(shirtNumber);
       if (cleanedBirthYear !== null && (!Number.isInteger(cleanedBirthYear) || cleanedBirthYear < 1900 || cleanedBirthYear > new Date().getFullYear()))
         return errorResponse("Anno di nascita non valido.", 400);
       if (role !== undefined && role !== "Portiere" && role !== "Difensore" && role !== "Attaccante")
         return errorResponse("Ruolo non valido.", 400);
       if (cleanedShirtNumber !== null && (!Number.isInteger(cleanedShirtNumber) || cleanedShirtNumber < 1 || cleanedShirtNumber > 99))
         return errorResponse("Numero di maglia non valido.", 400);
      const formattedLast = titleCase(cleanLastName);
      const formattedFirst = titleCase(cleanFirstName);
      const name = [formattedLast, formattedFirst].filter(Boolean).join(" ");
      const normalizedName = name.toLocaleLowerCase("it").normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
      const matchRef = adminDb.collection("matches").doc(matchId);
      const lineupRef = adminDb.collection("matchLineups").doc(matchId);
      const requestRef = adminDb.collection("lineupRequests").doc(`${matchId}__${teamId}`);
      const auditRef = adminDb.collection("lineupAdminEdits").doc();
      await adminDb.runTransaction(async (tx) => {
        await assertPlayerMergeUnlocked(adminDb, tx);
        const [matchSnap, lineupSnap, requestSnap] = await Promise.all([
          tx.get(matchRef), tx.get(lineupRef), tx.get(requestRef),
        ]);
        if (!matchSnap.exists || !lineupSnap.exists) throw new Error("Partita o formazione non trovata.");
        const match = matchSnap.data() ?? {};
        if (match.seasonId !== seasonId || match[side === "home" ? "homeTeamId" : "awayTeamId"] !== teamId)
          throw new Error("Squadra o stagione non associata alla partita.");
        const oldSide = asRecord(lineupSnap.data()?.[side]);
        if (oldSide.teamId !== teamId) throw new Error("Formazione della squadra non disponibile.");
        const oldGuests = Array.isArray(oldSide.guestPlayers) ? oldSide.guestPlayers.map(asRecord) : [];
        const existing = oldGuests.find((guest) => guest.id === guestId);
        if (!existing || existing.name !== expectedGuestName)
          throw new Error("Il nominativo è stato modificato: aggiorna la pagina prima di salvare.");
        await assertLineupSeasonReferencesAvailable(adminDb, tx, seasonId, { guestPlayers: [existing] });
        const updatedGuests = oldGuests.map((guest) => guest.id === guestId
          ? { ...guest, name, lastName: formattedLast, firstName: formattedFirst || null, normalizedName,
               birthYear: cleanedBirthYear, role: role ?? guest.role ?? null, shirtNumber: cleanedShirtNumber }
          : guest);
        const writes = lineupWrites(tx, new Map([[lineupRef.path, lineupSnap.data()], [requestRef.path, requestSnap.data()]]));
        const changedAt = FieldValue.serverTimestamp();
        writes.update(lineupRef, { [`${side}.guestPlayers`]: updatedGuests,
          [`${side}.adminEditedAt`]: changedAt, [`${side}.lastModifiedAt`]: changedAt,
          updatedAt: changedAt });
        if (requestSnap.exists) writes.update(requestRef, {
          guestPlayers: updatedGuests, adminEditedAt: changedAt, updatedAt: changedAt,
        });
        writes.set(auditRef, { matchId, seasonId, teamId, side, adminUid: uid,
          action: "rename_guest", guestId, previousGuestName: expectedGuestName,
          nextGuestName: name, source: "ludi-control", createdAt: changedAt });
        await writes.commit();
      });
      return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
    }

     if (body.action === "delete_guest") {
       const { matchId, seasonId, teamId, side, guestId, expectedGuestName } = body;
       if (!validId(matchId) || !validId(seasonId) || !validId(teamId) ||
           (side !== "home" && side !== "away") || !validId(guestId) ||
           typeof expectedGuestName !== "string") return errorResponse("Dati eliminazione non validi.", 400);
       const matchRef = adminDb.collection("matches").doc(matchId);
       const lineupRef = adminDb.collection("matchLineups").doc(matchId);
       const requestRef = adminDb.collection("lineupRequests").doc(`${matchId}__${teamId}`);
       const auditRef = adminDb.collection("lineupAdminEdits").doc();
       await adminDb.runTransaction(async (tx) => {
         await assertPlayerMergeUnlocked(adminDb, tx);
         const [matchSnap, lineupSnap, requestSnap] = await Promise.all([
           tx.get(matchRef), tx.get(lineupRef), tx.get(requestRef),
         ]);
         if (!matchSnap.exists || !lineupSnap.exists) throw new Error("Partita o formazione non trovata.");
         const match = matchSnap.data() ?? {};
         if (match.seasonId !== seasonId || match[side === "home" ? "homeTeamId" : "awayTeamId"] !== teamId)
           throw new Error("Squadra o stagione non associata alla partita.");
         const oldSide = asRecord(lineupSnap.data()?.[side]);
         if (oldSide.teamId !== teamId) throw new Error("Formazione della squadra non disponibile.");
         const oldGuests = Array.isArray(oldSide.guestPlayers) ? oldSide.guestPlayers.map(asRecord) : [];
         const original = oldGuests.find((guest) => guest.id === guestId);
         if (!original || original.name !== expectedGuestName)
           throw new Error("Giocatore già cambiato: aggiorna la schermata.");
         const nextGuests = oldGuests.filter((guest) => guest.id !== guestId);
         const nextApproved = stringIds(oldSide.approvedGuestIds).filter((id) => id !== guestId);
         const nextPlayerIds = stringIds(oldSide.playerIds).filter((id) => id !== guestId);
         const oldKeeper = asRecord(oldSide.goalkeeper);
         const isKeeper = oldSide.goalkeeperId === guestId || oldKeeper.guestPlayerId === guestId;
         const writes = lineupWrites(tx, new Map([[lineupRef.path, lineupSnap.data()], [requestRef.path, requestSnap.data()]]));
         const changedAt = FieldValue.serverTimestamp();
         const status = nextPlayerIds.length + nextGuests.length >= 5 ? "published" : "needs_review";
         writes.update(lineupRef, {
           [`${side}.guestPlayers`]: nextGuests,
           [`${side}.approvedGuestIds`]: nextApproved,
           [`${side}.playerIds`]: nextPlayerIds,
           [`${side}.status`]: status,
           ...(isKeeper ? { [`${side}.goalkeeperId`]: null, [`${side}.goalkeeper`]: null } : {}),
           [`${side}.adminEditedAt`]: changedAt,
           [`${side}.lastModifiedAt`]: changedAt,
           updatedAt: changedAt,
         });
         if (requestSnap.exists) writes.set(requestRef, {
           guestPlayers: nextGuests, approvedGuestIds: nextApproved,
           playerIds: nextPlayerIds, status,
           ...(isKeeper ? { goalkeeperId: null, goalkeeper: null } : {}),
           adminEditedAt: changedAt, updatedAt: changedAt,
         }, { merge: true });
         writes.set(auditRef, { matchId, seasonId, teamId, side, adminUid: uid,
           action: "delete_guest", guestId, previousGuestName: expectedGuestName,
           wasApproved: stringIds(oldSide.approvedGuestIds).includes(guestId),
           wasGoalkeeper: isKeeper, source: "ludi-control", createdAt: changedAt });
         await writes.commit();
       });
       return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
     }

    const { matchId, seasonId, teamId, side, playerIds, expectedPlayerIds,
      goalkeeperId, expectedGoalkeeperId, guestGoalkeeperName } = body;
    if (!validId(matchId) || !validId(seasonId) || !validId(teamId) || (side !== "home" && side !== "away"))
      return errorResponse("Partita, stagione o squadra non valida.", 400);
    if (!Array.isArray(playerIds) || !Array.isArray(expectedPlayerIds) ||
      playerIds.length > 100 || expectedPlayerIds.length > 100 ||
      !playerIds.every(validId) || !expectedPlayerIds.every(validId) ||
      new Set(playerIds).size !== playerIds.length || new Set(expectedPlayerIds).size !== expectedPlayerIds.length)
      return errorResponse("Elenco giocatori non valido.", 400);

    if (goalkeeperId !== null && goalkeeperId !== undefined && goalkeeperId !== "" && !validId(goalkeeperId))
      return errorResponse("Identificativo del portiere non valido.", 400);
    if (expectedGoalkeeperId !== null && expectedGoalkeeperId !== undefined && expectedGoalkeeperId !== "" && !validId(expectedGoalkeeperId))
      return errorResponse("Portiere precedente non valido.", 400);
    if (guestGoalkeeperName !== null && guestGoalkeeperName !== undefined && guestGoalkeeperName !== "" &&
      (typeof guestGoalkeeperName !== "string" || guestGoalkeeperName.trim().length > 100 || guestGoalkeeperName.trim().length < 2 ||
        !/^[\p{L}\p{M}'’ .-]+$/u.test(guestGoalkeeperName.trim())))
      return errorResponse("Nome del portiere provvisorio non valido.", 400);
    if (goalkeeperId && guestGoalkeeperName) return errorResponse("Scegli un solo portiere.", 400);

    const lineupRef = adminDb.collection("matchLineups").doc(matchId);
    const matchRef = adminDb.collection("matches").doc(matchId);
    const requestRef = adminDb.collection("lineupRequests").doc(`${matchId}__${teamId}`);
    const auditRef = adminDb.collection("lineupAdminEdits").doc();
    const validatedSide = side as Side;
    await adminDb.runTransaction(async (tx) => {
      await assertPlayerMergeUnlocked(adminDb, tx);
      const [matchSnap, lineupSnap, requestSnap] = await Promise.all([
        tx.get(matchRef), tx.get(lineupRef), tx.get(requestRef),
      ]);
      if (!matchSnap.exists) throw new Error("Partita non trovata.");
      const match = matchSnap.data() ?? {};
      if (match.seasonId !== seasonId || match[side === "home" ? "homeTeamId" : "awayTeamId"] !== teamId)
        throw new Error("Squadra o stagione non associata alla partita.");
      const old = asRecord(lineupSnap.data()?.[validatedSide]);
      const oldIds = stringIds(old.playerIds);
      const storedGoalkeeper = asRecord(old.goalkeeper);
      const oldGoalkeeper =
        typeof old.goalkeeperId === "string" && old.goalkeeperId.trim()
          ? old.goalkeeperId
          : storedGoalkeeper.kind === "guest"
            ? String(storedGoalkeeper.guestPlayerId ?? "")
            : storedGoalkeeper.kind === "roster"
              ? String(storedGoalkeeper.playerId ?? "")
              : "";
      if (oldGoalkeeper !== (typeof expectedGoalkeeperId === "string" ? expectedGoalkeeperId : ""))
        throw new Error("Il portiere è stato cambiato da un altro utente: aggiorna la pagina.");
      if (!sameSet(oldIds, expectedPlayerIds as string[]))
        throw new Error("La formazione è cambiata: aggiorna la pagina prima di salvare.");
      // Controlla i tesserati in rosa sul server, senza fidarsi delle opzioni del browser.
      const rosterQuery = adminDb.collection("seasonPlayers")
        .where("seasonId", "==", seasonId).where("teamId", "==", teamId);
      const rosterSnap = await tx.get(rosterQuery);
      const active = new Set(rosterSnap.docs.flatMap((doc) => {
        const data = doc.data();
        return data.status === "active" && typeof data.playerId === "string" ? [data.playerId] : [];
      }));
      if (!(playerIds as string[]).every((id) => active.has(id)))
        throw new Error("Uno o più giocatori non appartengono alla rosa attiva.");
      await assertExistingRosterPlayers(adminDb, tx, playerIds as string[]);
      const oldGuests = Array.isArray(old.guestPlayers) ? old.guestPlayers.map(asRecord) : [];
      let guests = oldGuests;
      let selectedGoalkeeper = typeof goalkeeperId === "string" ? goalkeeperId : "";
      if (selectedGoalkeeper && !(playerIds as string[]).includes(selectedGoalkeeper) &&
        !oldGuests.some((g) => g.id === selectedGoalkeeper && (g.approved === true || stringIds(old.approvedGuestIds).includes(selectedGoalkeeper) || oldGoalkeeper === selectedGoalkeeper)))
        throw new Error("Il portiere selezionato non è tra i convocati.");
      if (typeof guestGoalkeeperName === "string" && guestGoalkeeperName.trim()) {
        const name = guestGoalkeeperName.replace(/\s+/g, " ").trim();
        const normalized = name.toLocaleLowerCase("it").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
        const sameName = oldGuests.find((g) => typeof g.name === "string" &&
          g.name.toLocaleLowerCase("it").normalize("NFD").replace(/[\u0300-\u036f]/g, "") === normalized);
        const id = typeof sameName?.id === "string" ? sameName.id : `guest_admin_${createHash("sha256")
          .update(`${matchId}:${teamId}:${normalized}`).digest("hex").slice(0, 24)}`;
        if (!sameName) guests = [...oldGuests, { id, name, normalizedName: normalized }];
        selectedGoalkeeper = id;
      }
      if (oldGoalkeeper && !(playerIds as string[]).includes(oldGoalkeeper) &&
        !guests.some((g) => g.id === oldGoalkeeper) && !selectedGoalkeeper)
        throw new Error("Hai rimosso il portiere: indica chi giocherà in porta.");
      // Roster IDs are already checked by the shared P2C guard. Guest keepers
      // may have no profile, but must never reuse a tombstoned identity.
      if (selectedGoalkeeper && !(playerIds as string[]).includes(selectedGoalkeeper)) {
        if (!validId(selectedGoalkeeper) ||
            (await tx.get(adminDb.doc(`playerMergeTombstones/${selectedGoalkeeper}`))).exists)
          throw new Error(PLAYER_MERGE_MISSING);
      }
      await assertLineupSeasonReferencesAvailable(adminDb, tx, seasonId, {
        ...old, playerIds, guestPlayers: guests, goalkeeperId: selectedGoalkeeper || null,
      });
      if (requestSnap.exists) await assertLineupSeasonReferencesAvailable(adminDb, tx, seasonId, {
        ...requestSnap.data(), playerIds, guestPlayers: guests, goalkeeperId: selectedGoalkeeper || null,
      });
      const status = (playerIds as string[]).length + guests.length >= 5 ? "published" : "needs_review";
      const writes = lineupWrites(tx, new Map([[lineupRef.path, lineupSnap.data()], [requestRef.path, requestSnap.data()]]));
      const changedAt = FieldValue.serverTimestamp();
      writes.set(lineupRef, {
        matchId, seasonId,
        [validatedSide]: { ...old, teamId, status, playerIds, guestPlayers: guests, goalkeeperId: selectedGoalkeeper || null,
          adminEditedAt: changedAt, lastModifiedAt: changedAt },
        updatedAt: changedAt,
      }, { merge: true });
      if (requestSnap.exists) {
        writes.set(requestRef, {
          status, playerIds, guestPlayers: guests, goalkeeperId: selectedGoalkeeper || null,
          pendingPlayerConfirmation: null, pendingLineupEdit: null,
          unresolvedLabels: [], adminEditedAt: changedAt, updatedAt: changedAt,
        }, { merge: true });
      }
      writes.set(auditRef, { matchId, seasonId, teamId, side, adminUid: uid,
        previousPlayerIds: oldIds, nextPlayerIds: playerIds, previousGoalkeeperId: oldGoalkeeper || null, nextGoalkeeperId: selectedGoalkeeper || null, source: "ludi-control", createdAt: changedAt });
      await writes.commit();
    });
    return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof Error && error.message === SEASON_ARCHIVED_CODE)
      return errorResponse(SEASON_ARCHIVED_MESSAGE, 409);
    if (error instanceof Error && error.message === PLAYER_MERGE_BUSY)
      return errorResponse("Unione o ripristino giocatori in corso: riprovare dopo la conclusione.", 409);
    if (error instanceof Error && error.message === PLAYER_MERGE_MISSING)
      return errorResponse("Profilo giocatore non disponibile: aggiorna la formazione.", 409);
    if (error instanceof Error && error.message === IDENTITY_VERIFICATION_REQUIRED)
      return errorResponse(IDENTITY_VERIFICATION_REQUIRED, 409);
    console.error("Admin lineup save error:", error);
    return errorResponse(error instanceof Error ? error.message : "Salvataggio non riuscito.", 400);
  }
}
