import { describe, expect, it } from "vitest";
import { Timestamp } from "firebase-admin/firestore";
import { canApplyMergeInDemo, DEMO_PROJECT, mergePlanDigest } from "@/src/services/player/playerMergeSafety";
import { PlayerMergeService } from "@/src/services/player/PlayerMergeService";

const env: NodeJS.ProcessEnv = {NODE_ENV:"test",LUDI_PLAYER_MERGE_ENABLED:"true",LUDI_PLAYER_MERGE_V3_DEMO:"true",FIRESTORE_EMULATOR_HOST:"127.0.0.1:8188"};
const doc = (before:unknown) => ({path:"players/source",operation:"delete",before});
const digest = (before:unknown) => mergePlanDigest("admin","target","source",[doc(before)]);

describe("Player Merge V3-A safety",()=>{
  it("only allows the explicitly enabled loopback demo test",()=>{
    expect(canApplyMergeInDemo(env,DEMO_PROJECT)).toBe(true);
    expect(canApplyMergeInDemo({...env,NODE_ENV:"production"},DEMO_PROJECT)).toBe(false);
    expect(canApplyMergeInDemo(env,"ludi-os")).toBe(false);
    expect(canApplyMergeInDemo({...env,FIRESTORE_EMULATOR_HOST:"example.com:8188"},DEMO_PROJECT)).toBe(false);
    expect(canApplyMergeInDemo({...env,LUDI_PLAYER_MERGE_V3_DEMO:"false"},DEMO_PROJECT)).toBe(false);
  });
  it("canonicalizes map order but detects changed values and type",()=>{
    expect(digest({a:1,b:2})).toBe(digest({b:2,a:1}));
    expect(digest({a:1})).not.toBe(digest({a:"1"}));
    expect(digest({a:1})).not.toBe(digest({a:2}));
    expect(digest(new Timestamp(1,1))).not.toBe(digest(new Timestamp(1,2)));
  });
  it("binds the plan to operator, direction and documents",()=>{
    const a=mergePlanDigest("admin","target","source",[doc({x:1})]);
    expect(a).not.toBe(mergePlanDigest("other","target","source",[doc({x:1})]));
    expect(a).not.toBe(mergePlanDigest("admin","source","target",[doc({x:1})]));
    expect(a).not.toBe(mergePlanDigest("admin","target","source",[doc({x:1}),{path:"players/other",operation:"read",before:null}]));
  });
  it("disables legacy writes",async()=>{
    await expect(PlayerMergeService.merge({targetPlayerId:"target",sourcePlayerId:"source"})).rejects.toThrow("legacy disabilitato");
  });
});

describe("R4 demo-only authorization remains closed", () => {
  it.each(["ludi-os", "ludi-staging", "ludi-fantasy-league", "unknown"])("denies %s even with staging flags", id => {
    expect(canApplyMergeInDemo({...env, LUDI_ENVIRONMENT:"staging", LUDI_PLAYER_MERGE_STAGING_ENABLED:"true"}, id)).toBe(false);
  });
  it("rejects cloud execution even for the demo project", () => {
    expect(canApplyMergeInDemo({...env, NODE_ENV:"production"}, DEMO_PROJECT)).toBe(false);
    expect(canApplyMergeInDemo({...env, FIRESTORE_EMULATOR_HOST:undefined}, DEMO_PROJECT)).toBe(false);
  });
});

import { isLegacyPrivateNoOp } from "@/src/services/player/playerMergeSafety";
describe("Cloud restore legacy private no-op", () => {
  const before = {birthYear:1990};
  const commit = new Timestamp(10, 500);
  const older = new Timestamp(10, 499);
  it("accepts unchanged private profile with older timestamp", () => expect(isLegacyPrivateNoOp(before,before,before,older,commit)).toBe(true));
  it("rejects newer timestamp even with identical content", () => expect(isLegacyPrivateNoOp(before,before,before,new Timestamp(10,501),commit)).toBe(false));
  it("rejects missing timestamp", () => expect(isLegacyPrivateNoOp(before,before,before,undefined,commit)).toBe(false));
  it("rejects changed current data", () => expect(isLegacyPrivateNoOp(before,before,{birthYear:1991},older,commit)).toBe(false));
  it("rejects actual merge changes", () => expect(isLegacyPrivateNoOp(before,{...before,extra:true},before,older,commit)).toBe(false));
  it("rejects incompatible birth years", () => expect(isLegacyPrivateNoOp(before,{birthYear:1991},before,older,commit)).toBe(false));
  it("rejects missing source backup", () => expect(isLegacyPrivateNoOp(before,null,before,older,commit)).toBe(false));
  it("rejects missing current document", () => expect(isLegacyPrivateNoOp(before,before,null,older,commit)).toBe(false));
});
