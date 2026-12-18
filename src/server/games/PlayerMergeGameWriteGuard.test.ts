import { describe, expect, it, vi } from "vitest";
import { createTemporaryLineupGuestId } from "../../services/match/TemporaryMatchPlayer";
import type { Firestore, Transaction } from "firebase-admin/firestore";
import { assertGameWriteUnlocked, assertVotingReferencesCurrent, votingMergeableIds, withGameOperationWrite, withVotingWrite } from "./PlayerMergeGameWriteGuard";

function fake() {
  const docs = new Map<string, Record<string, unknown>>();
  const snap = (path: string) => ({ exists: docs.has(path), get: (key: string) => docs.get(path)?.[key] });
  const tx = {
    get: async (path: string) => snap(path),
    getAll: async (...paths: string[]) => paths.map(snap),
    create: (path: string, value: Record<string, unknown>) => { docs.set(path, value); },
    delete: (path: string) => { docs.delete(path); },
  };
  const db = {
    doc: (path: string) => path,
    collection: (path: string) => ({ doc: (id: string) => `${path}/${id}` }),
    runTransaction: async (work: (transaction: typeof tx) => Promise<unknown>) => work(tx),
    getAll: tx.getAll,
  } as unknown as Firestore;
  return { db, tx: tx as unknown as Transaction, docs };
}

describe("V3-F3 game write guards (isolated transaction double)", () => {
  it("blocks writes under the merge mutex and permits them after release", async () => {
    const { db, tx, docs } = fake();
    docs.set("playerMergeLocks/global", {});
    await expect(assertGameWriteUnlocked(db, tx)).rejects.toThrow("PLAYER_MERGE_BUSY");
    docs.clear();
    await expect(assertGameWriteUnlocked(db, tx)).resolves.toBeUndefined();
  });
  it("holds an operation lease across awaited work and releases it", async () => {
    const { db, docs } = fake();
    await expect(withVotingWrite(db, async () => {
      expect([...docs.keys()]).toHaveLength(1);
      expect([...docs.keys()][0]).toMatch(/^playerMergeAutomationLocks\//);
      await Promise.resolve();
      expect(docs.size).toBe(1);
      return 42;
    })).resolves.toBe(42);
    expect(docs.size).toBe(0);
  });
  it("uses the same mutex-visible lease for the complete quiz rollover", async () => {
    const { db, docs } = fake();
    await expect(withGameOperationWrite(db, "quiz-rollover", async () => {
      const [path] = [...docs.keys()];
      expect(path).toMatch(/^playerMergeAutomationLocks\//);
      expect(docs.get(path)?.kind).toBe("quiz-rollover");
      expect(docs.get(path)).not.toHaveProperty("expiresAtMs");
      await Promise.resolve();
      expect(docs.size).toBe(1);
      return 42;
    })).resolves.toBe(42);
    expect(docs.size).toBe(0);
  });
  it("never starts a rollover while merge owns the mutex", async () => {
    const { db, docs } = fake();
    docs.set("playerMergeLocks/global", {});
    const work = vi.fn(async () => true);
    await expect(withGameOperationWrite(db, "quiz-rollover", work)).rejects.toThrow("PLAYER_MERGE_BUSY");
    expect(work).not.toHaveBeenCalled();
    expect(docs.size).toBe(1);
  });
  it.each(["quiz-attempt", "games-reset"] as const)("protects %s and releases its lease on errors", async (kind) => {
    const { db, docs } = fake();
    const work = vi.fn(async () => {
      const [path] = [...docs.keys()];
      expect(path).toMatch(/^playerMergeAutomationLocks\//);
      expect(docs.get(path)?.kind).toBe(kind);
      throw new Error("WORK_FAILED");
    });
    docs.set("playerMergeLocks/global", {});
    await expect(withGameOperationWrite(db, kind, work)).rejects.toThrow("PLAYER_MERGE_BUSY");
    expect(work).not.toHaveBeenCalled();
    docs.clear();
    await expect(withGameOperationWrite(db, kind, work)).rejects.toThrow("WORK_FAILED");
    expect(work).toHaveBeenCalledOnce();
    expect(docs.size).toBe(0);
  });
  it("does not run protected work under a merge lock", async () => {
    const { db, docs } = fake();
    docs.set("playerMergeLocks/global", {});
    const work = vi.fn(async () => 1);
    await expect(withVotingWrite(db, work)).rejects.toThrow("PLAYER_MERGE_BUSY");
    expect(work).not.toHaveBeenCalled();
  });
  it("releases its own lease on ordinary errors", async () => {
    const { db, docs } = fake();
    await expect(withVotingWrite(db, async () => { throw new Error("WORK_FAILED"); })).rejects.toThrow("WORK_FAILED");
    expect(docs.size).toBe(0);
  });
  it("does not delete a lease with mismatched ownership", async () => {
    const { db, docs } = fake();
    await expect(withVotingWrite(db, async () => {
      const key = [...docs.keys()][0];
      docs.set(key, { token: "other" });
    })).rejects.toThrow("AUTOMATION_LOCK_NOT_OWNED");
    expect(docs.size).toBe(1);
  });
  it("checks deduplicated mergeable IDs and rejects a tombstoned reference", async () => {
    const { db, tx, docs } = fake();
    expect(votingMergeableIds(["real_1", "real_1", undefined, "guest:temporary"])).toEqual(["real_1"]);
    docs.set("playerMergeTombstones/real_1", {});
    await expect(assertVotingReferencesCurrent(db, tx, ["real_1"])).rejects.toThrow("STALE_VOTING_PLAYER");
    await expect(assertVotingReferencesCurrent(db, db, ["real_2"])).resolves.toBeUndefined();
  });
  it("E16 excludes archived guests from voting without excluding ordinary guests", async () => {
    const { db, tx } = fake();
    const archived = createTemporaryLineupGuestId({teamId:"demo",guestId:"archived-"+"a".repeat(64),name:"Demo Archived",role:"Attaccante"});
    const ordinary = createTemporaryLineupGuestId({teamId:"demo",guestId:"guest-normal",name:"Demo Guest",role:"Attaccante"});
    await expect(assertVotingReferencesCurrent(db, tx, [archived])).rejects.toThrow("STALE_VOTING_PLAYER");
    await expect(assertVotingReferencesCurrent(db, db, ["real_2", " "+archived+" "])).rejects.toThrow("STALE_VOTING_PLAYER");
    await expect(assertVotingReferencesCurrent(db, tx, [ordinary, "real_2"])).resolves.toBeUndefined();
  });
  it("fails closed if the reference budget is exceeded", async () => {
    const { db, tx } = fake();
    await expect(assertVotingReferencesCurrent(db, tx, Array.from({ length: 501 }, (_, i) => `p${i}`))).rejects.toThrow("VOTING_REFERENCE_LIMIT");
  });
});
