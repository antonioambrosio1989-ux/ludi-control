import "server-only";
import type { NextRequest } from "next/server";
import type { Transaction } from "firebase-admin/firestore";
import { awardMatchesForWeek, awardMatchIds, awardsAssigned } from "@/src/services/calendar/CalendarAwardMembership";
import { readLudiWeekDateScope, resolveLudiWeekDateMatches, validateLudiWeekDateScopeRequest, type LudiWeekDateRange } from "@/src/services/calendar/LudiWeekDateRange";
import { MatchweekDataBuilder } from "@/src/application/matchweek-data/MatchweekDataBuilder";
import type { CloudMatchReport } from "@/src/services/match/FirebaseMatchReportRepository";
import { getCalendarMatchweek, hasCalendarOverride } from "@/src/services/calendar/CalendarPlacement";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/src/lib/firebaseAdmin";
import { requireAdminApi } from "@/src/lib/requireAdminApi";
import { prepareShadowIndex, stageShadowIndex } from "@/src/services/player/playerMergeShadowIndex";
import { assertPlayerMergeUnlocked } from "@/src/services/player/playerMergeWriteGuard";
import { normalizeMatchweekAwards, assertSeasonMatchweekAwardReferencesAvailable } from "@/src/services/matchweek/MatchweekAwardsPlayerMergeGuard";

import { goalOfTheWeekScorerIds, parseGoalOfTheWeek, sameGoalOfTheWeek } from "@/src/services/matchweek/GoalOfTheWeek";
import { verifyWithdrawalPublishedSnapshot } from "@/src/services/withdrawal/WithdrawalPublishedBoundaryRules";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const reply = (data: object, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
const MAX_BYTES = 512 * 1024;
// Read the calendar in the same transaction as awards; legacy awards remain untouched.
type ResolvedAwards = { changed: boolean; ids: string[]; range?: LudiWeekDateRange; eligiblePlayerIds?: Set<string> };
async function resolveCalendarAwards(tx: Transaction, seasonId: string, week: number, existing?: Record<string, unknown>, requestedRange?: unknown): Promise<ResolvedAwards> {
  const range = validateLudiWeekDateScopeRequest(existing, requestedRange);
  const frozen = readLudiWeekDateScope(existing);
  const snapshot = await tx.get(adminDb.collection("matches").where("seasonId", "==", seasonId));
  const matches = snapshot.docs.flatMap(row => {
    const d = row.data();
    return typeof d.matchweek === "number" && (d.matchType === undefined || d.matchType === "regularSeason") ?
      [{ ...d, id: row.id, matchweek: d.matchweek as number, calendarMatchweek: d.calendarMatchweek as number | undefined,
        matchType: d.matchType as string | undefined, calendarRecovery: d.calendarRecovery === true, homeTeamId: d.homeTeamId, awayTeamId: d.awayTeamId, published: d.published, seasonId, date: d.date, status: d.status }] : [];
  });
  const changed = !!range || matches.some(m => hasCalendarOverride(m) || m.calendarRecovery) || existing?.calendarAwardMatchIds !== undefined;
  if (!changed) return { changed, ids: [] as string[] };
  const registrations = await tx.get(adminDb.collection("seasons").doc(seasonId).collection("withdrawalRegistrations"));
  const verified = verifyWithdrawalPublishedSnapshot(seasonId, registrations.docs.map(row => row.data()));
  const excluded = new Set(verified.filter(row => row.state === "active" && row.policy === "void_all").map(row => row.teamId));
  const eligible = matches.filter(m => !excluded.has(String(m.homeTeamId)) && !excluded.has(String(m.awayTeamId)));
  if (range) {
    if (!frozen && !matches.some(m => getCalendarMatchweek(m) === week)) throw new Error("STALE_AWARDS_DATE_SCOPE");
    // All reads occur before the transaction writes. Read reports by canonical
    // document ID, including legacy reports without a seasonId.
    const fixtures = eligible;
    const preliminary = resolveLudiWeekDateMatches(fixtures, [], seasonId, week, range, frozen?.matchIds);
    if (preliminary.invalidMatchIds.length || !preliminary.pendingMatchIds.length || preliminary.pendingMatchIds.length > 1500)
      throw new Error("STALE_AWARDS_DATE_SCOPE");
    const reports: CloudMatchReport[] = [];
    for (let offset = 0; offset < preliminary.pendingMatchIds.length; offset += 100) {
      const rows = await tx.getAll(...preliminary.pendingMatchIds.slice(offset, offset + 100)
        .map(id => adminDb.collection("matchReports").doc(id)));
      for (const row of rows) {
        const report = row.data();
        if (row.exists && report?.matchId === row.id) reports.push(report as CloudMatchReport);
      }
    }
    const plan = resolveLudiWeekDateMatches(fixtures, reports, seasonId, week, range, frozen?.matchIds);
    if (!plan.ready) throw new Error("STALE_AWARDS_DATE_SCOPE");
    const pool = MatchweekDataBuilder.build({ matchweek: week, matches: plan.matches, reports, players: [], teams: [], seasonPlayers: [], countPerMatch: true });
    return { changed: true, ids: plan.matchIds, range, eligiblePlayerIds: new Set(pool.players.filter(p => p.appearances > 0).map(p => p.playerId)) };
  }
  const selected = awardMatchesForWeek(eligible, week, existing);
  // A new unpublished fixture must not disappear from the award review.
  if (!awardsAssigned(existing) && (!selected.length || selected.some(m => m.published !== true))) throw new Error("STALE_AWARDS_CALENDAR");
  return { changed, ids: awardMatchIds(selected) };
}
function assertReviewedDateScope(resolved: ResolvedAwards, reviewed: unknown) {
  if (resolved.range && (!Array.isArray(reviewed) || reviewed.some(id => typeof id !== "string") ||
      JSON.stringify([...reviewed].sort()) !== JSON.stringify(resolved.ids))) throw new Error("STALE_AWARDS_DATE_SCOPE");
}

function assertDateAwardPlayers(resolved: ResolvedAwards, data: Record<string, unknown>) {
  if (!resolved.eligiblePlayerIds) return;
  const lineupIds = ["confirmedLineup", "suggestedLineup"].flatMap(field => {
    const lineup = data[field] as Record<string, unknown>;
    return [lineup.goalkeeperPlayerId, ...["defenderPlayerIds", "forwardPlayerIds", "outfieldPlayerIds"].flatMap(key => Array.isArray(lineup[key]) ? lineup[key] as unknown[] : [])];
  });
  const listed = [...lineupIds, data.suggestedMvpPlayerId,
    ...(data.confirmedTeamOfWeekPlayers as Record<string, unknown>[]).map(row => row.playerId),
    data.confirmedMvpPlayerId, (data.confirmedMvpPlayer as Record<string, unknown> | null)?.playerId];
  if (listed.some(id => id != null && !resolved.eligiblePlayerIds!.has(String(id))))
    throw new Error("INVALID_DATE_AWARD_PLAYER");
}

export async function POST(request: NextRequest) {
  try { await requireAdminApi(request); }
  catch { return reply({ error: "Accesso amministratore richiesto." }, 403); }
  try {
    if (Number(request.headers.get("content-length") ?? 0) > MAX_BYTES) return reply({ error: "Richiesta troppo grande." }, 413);
    const raw = await request.text();
    if (Buffer.byteLength(raw, "utf8") > MAX_BYTES) return reply({ error: "Richiesta troppo grande." }, 413);
    let input: unknown;
    try { input = JSON.parse(raw); } catch { return reply({ error: "Richiesta non valida." }, 400); }
    const data = normalizeMatchweekAwards(input);
    const ref = adminDb.collection("matchweekAwards").doc(`${data.seasonId}-mw${data.matchweek}`);
    await adminDb.runTransaction(async tx => {
      await assertPlayerMergeUnlocked(adminDb, tx);
      const before = await tx.get(ref);
      const existing = before.data();
      const requestFields = input as Record<string, unknown>;
      const resolved = await resolveCalendarAwards(tx, String(data.seasonId), Number(data.matchweek), existing, requestFields.reviewedAwardDateRange);
      const reviewed = requestFields.reviewedAwardMatchIds;
      assertReviewedDateScope(resolved, reviewed);
      if (resolved.range && !awardsAssigned(data)) throw new Error("INVALID_AWARDS");
      assertDateAwardPlayers(resolved, data);
      const freeze = resolved.changed && awardsAssigned(data) && !awardsAssigned(existing) && existing?.calendarAwardMatchIds === undefined;
      if ((freeze || existing?.calendarAwardMatchIds !== undefined) && (!Array.isArray(reviewed) || JSON.stringify([...reviewed].sort()) !== JSON.stringify(resolved.ids)))
        throw new Error("STALE_AWARDS_CALENDAR");
      // Top-level replacements remove obsolete nested values, while fields not
      // supplied by the existing client (including legacy metadata) survive.
      await assertSeasonMatchweekAwardReferencesAvailable(adminDb, tx, String(data.seasonId), { ...before.data(), ...data });
      const write = { ...data, ...(freeze ? { calendarAwardMatchIds: resolved.ids, ...(resolved.range ? { calendarAwardDateRange: resolved.range } : {}) } : {}), createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() };
      const shadow = await prepareShadowIndex(adminDb, tx);
      stageShadowIndex(adminDb, tx, shadow, [{path: ref.path, after: { ...before.data(), ...write }}]);
      tx.set(ref, write, { mergeFields: Object.keys(write) });
    });
    return reply({ ok: true });
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code === "INVALID_LUDI_WEEK_DATE_RANGE") return reply({ code, error: "Intervallo di date non valido." }, 400);
    if (["LUDI_WEEK_SCOPE_LOCKED", "INVALID_LUDI_WEEK_DATE_SNAPSHOT", "STALE_AWARDS_DATE_SCOPE", "INVALID_DATE_AWARD_PLAYER"].includes(code)) return reply({ code, error: "Periodo bloccato, dati cambiati o giocatori non idonei. Ricarica e verifica il periodo." }, 409);
    if (code === "INVALID_AWARDS" || code === "INVALID_PUBLICATION") return reply({ code, error: "Dati dei premi o della pubblicazione non validi." }, 400);
    if (code === "STALE_AWARDS_CALENDAR") return reply({ code, error: "Calendario modificato o non ancora pubblicato. Aggiorna la giornata prima di assegnare i premi." }, 409);
    if (code === "PLAYER_MERGE_BUSY") return reply({ code, error: "Unione o ripristino giocatori in corso. Riprova dopo la conclusione." }, 409);
    if (code === "INDIVIDUAL_SEASON_ARCHIVED") return reply({ code, error: "I premi contengono un giocatore archiviato in questa stagione. Ricarica e correggi i riferimenti." }, 409);
    if (code === "STALE_AWARDS_PLAYER") return reply({ code, error: "I premi contengono un giocatore unificato o archiviato. Aggiorna la pagina e correggi i riferimenti." }, 409);
    if (code === "AWARDS_TOO_LARGE") return reply({ code, error: "Troppi identificativi da verificare." }, 413);
    console.error("Matchweek awards operation failed", error);
    return reply({ error: "Salvataggio dei premi non riuscito." }, 500);
  }
}


// Independent editorial change; never rewrites TOTW/POTW or their timestamps.
export async function PATCH(request: NextRequest) {
  try { await requireAdminApi(request, true); }
  catch { return reply({ error: "Accesso amministratore richiesto." }, 403); }
  try {
    if (Number(request.headers.get("content-length") ?? 0) > MAX_BYTES) return reply({ error: "Richiesta troppo grande." }, 413);
    const raw = await request.text();
    if (Buffer.byteLength(raw, "utf8") > MAX_BYTES) return reply({ error: "Richiesta troppo grande." }, 413);
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("INVALID_GOTW");
    const input = parsed as Record<string, unknown>;
    if (Object.keys(input).some(key => !["seasonId", "matchweek", "selection", "expected", "reviewedAwardDateRange", "reviewedAwardMatchIds"].includes(key)) ||
        typeof input.seasonId !== "string" || !/^[A-Za-z0-9_-]{1,180}$/.test(input.seasonId) ||
        typeof input.matchweek !== "number" || !Number.isSafeInteger(input.matchweek) || input.matchweek < 1) throw new Error("INVALID_GOTW");
    const { seasonId, matchweek } = input;
    const selection = parseGoalOfTheWeek(input.selection);
    const expected = parseGoalOfTheWeek(input.expected);
    const seasonRef = adminDb.collection("seasons").doc(seasonId);
    const ref = adminDb.collection("matchweekAwards").doc(`${seasonId}-mw${matchweek}`);
    await adminDb.runTransaction(async tx => {
      await assertPlayerMergeUnlocked(adminDb, tx);
      const [before, season] = await tx.getAll(ref, seasonRef);
      const existing = before.data();
      if (!season.exists || typeof season.data()?.competitionId !== "string" ||
          (existing && (existing.seasonId !== seasonId || existing.matchweek !== matchweek))) throw new Error("INVALID_GOTW");
      if (!sameGoalOfTheWeek(parseGoalOfTheWeek(existing?.goalOfTheWeek ?? null), expected)) throw new Error("STALE_GOTW");
      validateLudiWeekDateScopeRequest(existing, input.reviewedAwardDateRange);
      const resolved = selection ? await resolveCalendarAwards(tx, seasonId, matchweek, existing, input.reviewedAwardDateRange) : undefined;
      if (resolved) assertReviewedDateScope(resolved, input.reviewedAwardMatchIds);
      if (selection) {
        const [match, report, player] = await tx.getAll(
          adminDb.collection("matches").doc(selection.matchId),
          adminDb.collection("matchReports").doc(selection.matchId),
          adminDb.collection("players").doc(selection.playerId),
        );
        const registrations = await tx.get(seasonRef.collection("withdrawalRegistrations"));
        const verified = verifyWithdrawalPublishedSnapshot(seasonId, registrations.docs.map(row => row.data()));
        const m = match.data();
        if (!m || !player.exists || player.data()?.competitionId !== season.data()?.competitionId ||
            (resolved?.changed && !resolved.ids.includes(match.id)) ||
            !goalOfTheWeekScorerIds({ ...m, id: match.id, matchweek: resolved?.changed ? matchweek : m.matchweek }, report.data(), seasonId, matchweek).includes(selection.playerId) ||
            verified.some(row => row.state === "active" && row.policy === "void_all" &&
              [String(m.homeTeamId), String(m.awayTeamId)].includes(row.teamId))) throw new Error("INVALID_GOTW_SCORER");
      }
      if (!existing && !selection) return;
      const emptyLineup = { goalkeeperPlayerId: null, defenderPlayerIds: [], forwardPlayerIds: [], outfieldPlayerIds: [] };
      const frozen = resolved?.changed && selection && !awardsAssigned(existing) && existing?.calendarAwardMatchIds === undefined ? { calendarAwardMatchIds: resolved.ids, ...(resolved.range ? { calendarAwardDateRange: resolved.range } : {}) } : {};
      const write = existing ? { goalOfTheWeek: selection, ...frozen } : {
        seasonId, matchweek, status: "draft",
        suggestedLineup: emptyLineup, confirmedLineup: emptyLineup, confirmedTeamOfWeekPlayers: [],
        goalOfTheWeek: selection, ...frozen, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
      };
      const after = { ...existing, ...write };
      await assertSeasonMatchweekAwardReferencesAvailable(adminDb, tx, seasonId, after);
      const shadow = await prepareShadowIndex(adminDb, tx);
      stageShadowIndex(adminDb, tx, shadow, [{ path: ref.path, after }]);
      if (existing) tx.update(ref, write); else tx.create(ref, write);
    });
    return reply({ ok: true });
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code === "INVALID_LUDI_WEEK_DATE_RANGE") return reply({ code, error: "Intervallo di date non valido." }, 400);
    if (["LUDI_WEEK_SCOPE_LOCKED", "INVALID_LUDI_WEEK_DATE_SNAPSHOT", "STALE_AWARDS_DATE_SCOPE"].includes(code)) return reply({ code, error: "Periodo bloccato o dati cambiati. Ricarica e verifica il periodo." }, 409);
    if (error instanceof SyntaxError || code === "INVALID_GOTW") return reply({ error: "Selezione GOTW non valida." }, 400);
    if (code === "STALE_AWARDS_CALENDAR") return reply({ error: "Calendario modificato o non ancora pubblicato. Ricarica la pagina." }, 409);
    if (code === "INVALID_GOTW_SCORER") return reply({ error: "Il giocatore non risulta marcatore di una gara ufficiale della Matchweek." }, 409);
    if (code === "STALE_GOTW") return reply({ error: "GOTW modificato da un altro amministratore. Ricarica la pagina." }, 409);
    if (code === "PLAYER_MERGE_BUSY" || code === "STALE_AWARDS_PLAYER" || code === "INDIVIDUAL_SEASON_ARCHIVED") return reply({ error: "Riferimenti giocatore non disponibili. Ricarica la pagina." }, 409);
    console.error("GOTW operation failed", error);
    return reply({ error: "Salvataggio GOTW non riuscito." }, 500);
  }
}
