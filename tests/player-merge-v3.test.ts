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
