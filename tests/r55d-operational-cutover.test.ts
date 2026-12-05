import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { Firestore } from "firebase-admin/firestore";
import {
  assertProductionOperationalDb, operationalSeasonIdentityAllowed, productionOperationalApiEnabled,
  productionOperationalClientEnabled, productionPlayerCompetitionMatches, productionSeasonCompetitionId,
} from "../src/services/operations/productionOperationalEnvironment";
import { finalStageDemoApiEnabled, finalStageOperationalApiEnabled } from "../src/services/final-stage/finalStageRosterEnvironment";
import { communicationDemoApiEnabled, communicationOperationalApiEnabled } from "../src/services/discipline/communicationDemoEnvironment";
import { canApplyMergeInDemo } from "../src/services/player/playerMergeSafety";
import { handleFinalStageDemoApi } from "../src/services/final-stage/finalStageRosterDemoApi";
import { createFinalStageRosterDemoClient, createFinalStageRosterServerCandidateClient, createFinalStageRosterOperationalClient } from "../src/services/final-stage/finalStageRosterDemoClient";
import { writeFinalStageRosterDemo, writeFinalStageRosterServerCandidate, editFinalStageRosterServerCandidate } from "../src/services/final-stage/finalStageRosterDemo";
import { readCommunicationDemo, readCommunicationOperational, writeCommunicationDemo, writeCommunicationOperational } from "../src/services/discipline/communicationWriteDemo";

// A production-shaped environment is tested only against an in-memory object.
// This file never creates a Firebase SDK app, opens a socket, or calls live data.
const live: NodeJS.ProcessEnv = {
  NODE_ENV: "production", VERCEL_ENV: "production", VERCEL_TARGET_ENV: "production",
  FIREBASE_ADMIN_PROJECT_ID: "ludi-os", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "ludi-os",
  GCLOUD_PROJECT: "ludi-os", GOOGLE_CLOUD_PROJECT: "ludi-os",
  LUDI_OPERATIONAL_API_WRITES_ENABLED: "true",
  FIRESTORE_EMULATOR_HOST: undefined, FIREBASE_AUTH_EMULATOR_HOST: undefined,
  NEXT_PUBLIC_USE_FIREBASE_EMULATORS: "false", LUDI_PLAYER_MERGE_ENABLED: "true",
  LUDI_PLAYER_MERGE_V3_DEMO: "false", LUDI_PLAYER_MERGE_V3_I5_DEMO: "false",
  LUDI_FINAL_STAGE_LOCAL_UI: "false", LUDI_FINAL_STAGE_CUTOVER_DEMO: "false",
};
function stubLive() { for (const [k,v] of Object.entries(live)) vi.stubEnv(k, v); }
afterEach(() => vi.unstubAllEnvs());
const actor = "admin-uid", seasonId = "season-2026", teamId = "team-01", playerId = "player-01", competitionId = "competition-01";
const row = { seasonId, teamId, playerId, role: "Attaccante" as const, shirtNumber: 8 };
const target = { seasonId, week: 1, phase: "regular" as const };
const content = { title: "Comunicato di test", judgeSanctions: [{ id: "judge-test", playerId, playerName: "Test Player", teamId, teamName: "Test Team", suspensionMatches: 2 }], directRedSanctions: [], accumulationSanctions: [], warnings: [], clubFines: [] };

describe("R5.5D production gate (no live connections)", () => {
  it("admits only the explicitly enabled production operational APIs; merge stays disabled", () => {
    expect(productionOperationalApiEnabled(live)).toBe(true);
    expect(finalStageOperationalApiEnabled(live)).toBe(true);
    expect(communicationOperationalApiEnabled(live)).toBe(true);
    expect(finalStageDemoApiEnabled(live)).toBe(false);
    expect(communicationDemoApiEnabled(live)).toBe(false);
    expect(canApplyMergeInDemo(live, "ludi-os")).toBe(false);
  });
  const invalid: Partial<NodeJS.ProcessEnv>[] = [
    { LUDI_OPERATIONAL_API_WRITES_ENABLED: undefined }, { LUDI_OPERATIONAL_API_WRITES_ENABLED: "false" },
    { VERCEL_ENV: "preview" }, { VERCEL_ENV: undefined }, { VERCEL_TARGET_ENV: "preview" }, { NODE_ENV: "development" },
    { FIREBASE_ADMIN_PROJECT_ID: "demo-ludi-player-merge-v3" }, { NEXT_PUBLIC_FIREBASE_PROJECT_ID: "other" },
    { GCLOUD_PROJECT: "other" }, { GOOGLE_CLOUD_PROJECT: "other" },
    { FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080" }, { FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099" },
    { NEXT_PUBLIC_USE_FIREBASE_EMULATORS: "true" }, { LUDI_PLAYER_MERGE_V3_DEMO: "true" },
    { LUDI_PLAYER_MERGE_V3_I5_DEMO: "true" }, { LUDI_FINAL_STAGE_LOCAL_UI: "true" }, { LUDI_FINAL_STAGE_CUTOVER_DEMO: "true" },
  ];
  it.each(invalid)("fails closed for %j", override => {
    const env = { ...live, ...override };
    expect(productionOperationalApiEnabled(env)).toBe(false);
    expect(finalStageOperationalApiEnabled(env)).toBe(false);
    expect(communicationOperationalApiEnabled(env)).toBe(false);
  });
  it("rejects other database identities before any I/O", () => {
    expect(() => assertProductionOperationalDb({ projectId: "ludi-os", databaseId: "default" }, live)).not.toThrow();
    expect(() => assertProductionOperationalDb({ projectId: "ludi-os", databaseId: "(default)" }, live)).toThrow("OPERATIONAL_API_DISABLED");
    expect(() => assertProductionOperationalDb({ projectId: "demo-ludi-player-merge-v3", databaseId: "default" }, live)).toThrow("OPERATIONAL_API_DISABLED");
    expect(() => assertProductionOperationalDb({ projectId: "ludi-os" }, live)).toThrow("OPERATIONAL_API_DISABLED");
  });
  it("separates synthetic data, refuses missing competition, and compares exact identity", () => {
    expect(operationalSeasonIdentityAllowed("production", undefined)).toBe(true);
    expect(operationalSeasonIdentityAllowed("production", false)).toBe(true);
    expect(operationalSeasonIdentityAllowed("production", true)).toBe(false);
    expect(operationalSeasonIdentityAllowed("demo", undefined)).toBe(false);
    expect(operationalSeasonIdentityAllowed("demo", true)).toBe(true);
    expect(() => productionSeasonCompetitionId(undefined)).toThrow("OPERATIONAL_COMPETITION_REQUIRED");
    expect(productionSeasonCompetitionId(competitionId)).toBe(competitionId);
    expect(productionPlayerCompetitionMatches(undefined, competitionId)).toBe(false);
    expect(productionPlayerCompetitionMatches("other", competitionId)).toBe(false);
    expect(productionPlayerCompetitionMatches(competitionId, competitionId)).toBe(true);
  });
  it("does not acquire auth or dispatch on the disabled route; active mode still requires admin", async () => {
    const deps = { authorize: vi.fn(async () => { throw new Error("UNAUTHORIZED"); }), write: vi.fn(async () => ({})), edit: vi.fn(async () => ({})) };
    const request = () => new NextRequest("https://example.invalid/api/admin/final-stage-roster", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "import", payload: { seasonId, players: [row] } }) });
    expect((await handleFinalStageDemoApi(request(), { ...live, LUDI_OPERATIONAL_API_WRITES_ENABLED: "false" }, deps)).status).toBe(404);
    expect(deps.authorize).not.toHaveBeenCalled();
    expect((await handleFinalStageDemoApi(request(), live, deps)).status).toBe(401);
    expect(deps.write).not.toHaveBeenCalled(); expect(deps.edit).not.toHaveBeenCalled();
  });
  it("client admits production explicitly, without relaxing the old demo adapters", async () => {
    expect(productionOperationalClientEnabled("production", "ludi-os", "false")).toBe(true);
    expect(productionOperationalClientEnabled("production", "ludi-os", "true")).toBe(false);
    expect(productionOperationalClientEnabled("development", "ludi-os", "false")).toBe(false);
    const getIdToken = vi.fn(async () => "test-token");
    const transport = vi.fn(async (_path: string, _init: RequestInit) => { void _path; void _init; return Response.json({ result: {} }); });
    const deps = { projectId: "ludi-os", getIdToken, transport };
    await expect(createFinalStageRosterDemoClient(deps).createMany([row])).rejects.toThrow();
    await expect(createFinalStageRosterServerCandidateClient(deps).createMany([row])).rejects.toThrow("DEMO_ONLY");
    await expect(createFinalStageRosterOperationalClient(deps, false).createMany([row])).rejects.toThrow("DEMO_ONLY");
    expect(transport).not.toHaveBeenCalled(); expect(getIdToken).not.toHaveBeenCalled();
    await createFinalStageRosterOperationalClient(deps, true).createMany([row]);
    expect(transport.mock.calls[0][0]).toBe("/api/admin/final-stage-roster");
    expect(transport.mock.calls[0][1].headers).toMatchObject({ Authorization: "Bearer test-token" });
  });
});

type Data = Record<string, unknown>;
type Ref = { path: string; id: string; collection: (name: string) => Query };
type Query = { path: string; where: (field: string, op: string, value: unknown) => Query; limit: (size: number) => Query; doc: (id?: string) => Ref; filters: [string, unknown][]; max: number };
// In-memory transaction fixture: pending writes are committed only after the
// callback resolves, and a read after a write is rejected just like Firestore.
function fixture() {
  const docs = new Map<string, Data>([
    [`admins/${actor}`, { active: true }],
    [`seasons/${seasonId}`, { status: "active", competitionId }],
    [`seasons/${seasonId}/teamEntries/${teamId}`, { teamId, status: "active" }],
    [`players/${playerId}`, { competitionId }],
    ["seasonPlayers/membership-01", { ...row, status: "active", createdAt: null }],
  ]);
  let generated = 0;
  const ref = (path: string): Ref => ({ path, id: path.split("/").at(-1)!, collection: name => query(`${path}/${name}`) });
  const query = (path: string, filters: [string, unknown][] = [], max = Infinity): Query => ({ path, filters, max,
    where: (field, op, value) => { if (op !== "==") throw new Error("fixture query"); return query(path, [...filters, [field, value]], max); },
    limit: size => query(path, filters, size), doc: id => ref(`${path}/${id ?? `new-${++generated}`}`),
  });
  const snap = (r: Ref) => { const data = docs.get(r.path); return { ref: r, id: r.id, exists: data !== undefined, get: (name: string) => data?.[name], data: () => data, updateTime: data ? { seconds: 100, nanoseconds: 0 } : undefined }; };
  const runTransaction = vi.fn(async (fn: (tx: object) => Promise<unknown>) => {
    const writes: (() => void)[] = [];
    function beforeRead() { if (writes.length) throw new Error("READ_AFTER_WRITE"); }
    const result = await fn({
      get: async (target: Ref | Query) => {
        beforeRead();
        if (!("filters" in target)) return snap(target);
        const found = [...docs.entries()].filter(([path, data]) => path.startsWith(`${target.path}/`) && path.slice(target.path.length + 1).indexOf("/") === -1 && target.filters.every(([k,v]) => data[k] === v)).slice(0, target.max).map(([path]) => snap(ref(path)));
        return { docs: found, size: found.length, empty: found.length === 0 };
      },
      getAll: async (...refs: Ref[]) => { beforeRead(); return refs.map(snap); },
      create: (r: Ref, value: Data) => { if (docs.has(r.path)) throw new Error("ALREADY_EXISTS"); writes.push(() => { docs.set(r.path, value); }); },
      set: (r: Ref, value: Data) => { writes.push(() => { docs.set(r.path, value); }); },
      update: (r: Ref, value: Data) => { writes.push(() => { docs.set(r.path, { ...docs.get(r.path), ...value }); }); },
      delete: (r: Ref) => { writes.push(() => { docs.delete(r.path); }); },
    });
    writes.forEach(commit => commit()); return result;
  });
  const db = { projectId: "ludi-os", databaseId: "default", doc: ref, collection: query, runTransaction } as unknown as Firestore;
  const registrations = () => [...docs.entries()].filter(([path]) => path.startsWith("finalStagePlayers/"));
  return { db, docs, runTransaction, registrations };
}

describe("R5.5D production-shaped service transactions, entirely in memory", () => {
  it("legacy demo entry points never acquire a live transaction", async () => {
    stubLive(); const f = fixture();
    await expect(writeFinalStageRosterDemo(f.db, { seasonId, players: [row] })).rejects.toThrow("SOLO EMULATORI DEMO");
    await expect(readCommunicationDemo(f.db, target)).rejects.toThrow("COMM_DEMO_ONLY");
    await expect(writeCommunicationDemo(f.db, { ...target, action: "draft", expectedVersion: null, content })).rejects.toThrow("COMM_DEMO_ONLY");
    expect(f.runTransaction).not.toHaveBeenCalled();
  });
  it("imports an ordinary roster, requires displayed replacement, and removes only the registration", async () => {
    stubLive(); const f = fixture();
    expect(await writeFinalStageRosterServerCandidate(f.db, { seasonId, players: [row] }, actor)).toEqual({ created: 1, removed: 0 });
    const [path] = f.registrations()[0]; const id = path.split("/")[1];
    await expect(writeFinalStageRosterServerCandidate(f.db, { seasonId, replaceTeamId: teamId, players: [row] }, actor)).rejects.toThrow("FINAL_STAGE_INVALID_REQUEST");
    await expect(writeFinalStageRosterServerCandidate(f.db, { seasonId, replaceTeamId: teamId, players: [row], expectedRoster: [] }, actor)).rejects.toThrow("FINAL_STAGE_STALE_ROSTER");
    await expect(editFinalStageRosterServerCandidate(f.db, { seasonId, finalStagePlayerId: id, expectedPlayerId: "different", action: "remove" }, actor)).rejects.toThrow("FINAL_STAGE_STALE_IDENTITY");
    expect(await editFinalStageRosterServerCandidate(f.db, { seasonId, finalStagePlayerId: id, expectedPlayerId: playerId, action: "update", teamId, role: "Difensore", shirtNumber: 10 }, actor)).toEqual({ updated: 1, removed: 0 });
    expect(f.docs.get(path)).toMatchObject({ role: "Difensore", shirtNumber: 10 });
    expect(await editFinalStageRosterServerCandidate(f.db, { seasonId, finalStagePlayerId: id, expectedPlayerId: playerId, action: "remove" }, actor)).toEqual({ updated: 0, removed: 1 });
    expect(f.registrations()).toHaveLength(0); expect(f.docs.has(`players/${playerId}`)).toBe(true); expect(f.docs.has("seasonPlayers/membership-01")).toBe(true);
    expect([...f.docs.keys()].some(path => path.startsWith("playerMergeShadowIndex"))).toBe(false);
  });
  it("roster rejects mismatched competition, inactive admin, mutex, tombstone and synthetic season", async () => {
    stubLive(); const f = fixture(); const write = () => writeFinalStageRosterServerCandidate(f.db, { seasonId, players: [row] }, actor);
    f.docs.set(`players/${playerId}`, { competitionId: "other" });
    await expect(write()).rejects.toThrow("FINAL_STAGE_PLAYER_COMPETITION_MISMATCH");
    f.docs.set(`players/${playerId}`, { competitionId });
    f.docs.set(`admins/${actor}`, { active: false }); await expect(write()).rejects.toThrow("FORBIDDEN");
    f.docs.set(`admins/${actor}`, { active: true });
    f.docs.set("playerMergeLocks/global", {}); await expect(write()).rejects.toThrow("PLAYER_MERGE_BUSY"); f.docs.delete("playerMergeLocks/global");
    f.docs.set(`playerMergeTombstones/${playerId}`, {}); await expect(write()).rejects.toThrow("PLAYER_MERGE_MISSING"); f.docs.delete(`playerMergeTombstones/${playerId}`);
    f.docs.set(`seasons/${seasonId}`, { status: "active", competitionId, synthetic: true });
    await expect(write()).rejects.toThrow("FINAL_STAGE_DEMO_SEASON_NOT_WRITABLE");
    expect(f.registrations()).toHaveLength(0);
  });
  it("blocks orphan Shadow rows and initialized Shadow revision in both service paths", async () => {
    stubLive(); const f = fixture();
    for (const path of ["playerMergeShadowIndexRows/orphan", "playerMergeShadowIndexState/global"]) {
      f.docs.set(path, {});
      await expect(writeFinalStageRosterServerCandidate(f.db, { seasonId, players: [row] }, actor)).rejects.toThrow("FINAL_STAGE_SHADOW_STATE_PRESENT");
      await expect(writeCommunicationOperational(f.db, { ...target, action: "draft", expectedVersion: null, content }, actor)).rejects.toThrow("COMM_SHADOW_STATE_PRESENT");
      f.docs.delete(path);
    }
    expect(f.registrations()).toHaveLength(0); expect(f.docs.has(`officialCommunications/${seasonId}-mw1`)).toBe(false);
  });
  it("writes a revision-bound regular communication and rejects cross-competition or stale changes", async () => {
    stubLive(); const f = fixture(); const path = `officialCommunications/${seasonId}-mw1`;
    expect(await readCommunicationOperational(f.db, target, actor)).toEqual({ version: null, communication: null });
    const draft = { ...target, action: "draft" as const, expectedVersion: null, content };
    f.docs.set(`players/${playerId}`, { competitionId: "other" }); await expect(writeCommunicationOperational(f.db, draft, actor)).rejects.toThrow("COMM_PLAYER_COMPETITION_MISMATCH");
    expect(f.docs.has(path)).toBe(false); f.docs.set(`players/${playerId}`, { competitionId });
    await expect(writeCommunicationOperational(f.db, draft, actor)).resolves.toBe(`${seasonId}-mw1`);
    expect(f.docs.get(path)).toMatchObject({ status: "draft", title: content.title });
    expect((await readCommunicationOperational(f.db, target, actor)).version).toBe("100:0");
    await expect(writeCommunicationOperational(f.db, draft, actor)).rejects.toThrow("COMM_STALE");
    f.docs.set("playerMergeLocks/global", {});
    await expect(writeCommunicationOperational(f.db, { ...draft, expectedVersion: "100:0" }, actor)).rejects.toThrow("COMM_BUSY");
    f.docs.delete("playerMergeLocks/global"); f.docs.set(`admins/${actor}`, { active: false });
    await expect(readCommunicationOperational(f.db, target, actor)).rejects.toThrow("FORBIDDEN");
    expect(f.docs.get(path)).toMatchObject({ status: "draft" });
  });
  it("publishes regular discipline atomically without writing to merge or Shadow collections", async () => {
    stubLive(); const f = fixture(); const path = `officialCommunications/${seasonId}-mw1`;
    await writeCommunicationOperational(f.db, { ...target, action: "draft", expectedVersion: null, content }, actor);
    await writeCommunicationOperational(f.db, { ...target, action: "publish", expectedVersion: "100:0", content }, actor);
    expect(f.docs.get(path)).toMatchObject({ status: "published" });
    expect(f.docs.get(`disciplinarySuspensions/judge-${seasonId}-mw1-judge-test`)).toMatchObject({ playerId, remainingMatches: 2, status: "active" });
    await writeCommunicationOperational(f.db, { ...target, action: "unpublish", expectedVersion: "100:0" }, actor);
    expect(f.docs.get(path)).toMatchObject({ status: "draft" });
    expect(f.docs.get(`disciplinarySuspensions/judge-${seasonId}-mw1-judge-test`)).toMatchObject({ remainingMatches: 2 });
    expect([...f.docs.keys()].some(path => path.startsWith("playerMerge"))).toBe(false);
  });
  it("generates and publishes Final Stage from authoritative match reports", async () => {
    stubLive(); const f = fixture(); const matchId = "fs-match-01"; const fs = { ...target, phase: "finalStage" as const };
    f.docs.set(`players/${playerId}`, { competitionId, firstName: "Test", lastName: "Player" });
    f.docs.set(`teams/${teamId}`, { name: "Test Team" }); f.docs.set("teams/away-team", { name: "Away" });
    f.docs.set(`finalStageMatches/${matchId}`, { seasonId, finalStageWeek: 1, homeTeamId: teamId, awayTeamId: "away-team", status: "played", date: "2026-01-05", time: "21:00" });
    f.docs.set(`finalStageMatchReports/${matchId}`, { seasonId, matchId, status: "published", data: { performances: { test: { playerId, teamId, yellowCards: 1, redCards: 0, directRedCards: 0 } } } });
    await writeCommunicationOperational(f.db, { ...fs, action: "generate", expectedVersion: null }, actor);
    expect(f.docs.get(`disciplinaryRecords/${seasonId}-${playerId}`)).toMatchObject({ seasonYellowCards: 1 });
    expect(f.docs.get(`finalStageOfficialCommunications/${seasonId}-fs1`)).toMatchObject({ status: "draft", finalStageWeek: 1 });
    await writeCommunicationOperational(f.db, { ...fs, action: "publish", expectedVersion: "100:0" }, actor);
    expect(f.docs.get(`finalStageOfficialCommunications/${seasonId}-fs1`)).toMatchObject({ status: "published" });
  });
  it("does not create transactions for disabled, wrong database or missing actor", async () => {
    stubLive(); const f = fixture();
    vi.stubEnv("LUDI_OPERATIONAL_API_WRITES_ENABLED", "false");
    await expect(writeFinalStageRosterServerCandidate(f.db, { seasonId, players: [row] }, actor)).rejects.toThrow();
    await expect(readCommunicationOperational(f.db, target, actor)).rejects.toThrow();
    vi.stubEnv("LUDI_OPERATIONAL_API_WRITES_ENABLED", "true");
    await expect(readCommunicationOperational(f.db, target, "")).rejects.toThrow("FORBIDDEN");
    const other = { ...f.db, databaseId: "(default)" } as unknown as Firestore;
    await expect(readCommunicationOperational(other, target, actor)).rejects.toThrow("OPERATIONAL_API_DISABLED");
    expect(f.runTransaction).not.toHaveBeenCalled();
  });
});
