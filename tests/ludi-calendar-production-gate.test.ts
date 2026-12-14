import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { calendarApplyEmulatorEnabled, calendarApplyProductionEnabled, calendarApplyWriteEnabled, CALENDAR_PRODUCTION_FLAG } from "../src/server/calendar/CalendarReorganizationApplyGate";

const production = { NODE_ENV: "production", VERCEL: "1", VERCEL_ENV: "production", VERCEL_TARGET_ENV: "production",
  FIREBASE_ADMIN_PROJECT_ID: "ludi-os", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "ludi-os", [CALENDAR_PRODUCTION_FLAG]: "1" };
const db = { projectId: "ludi-os", databaseId: "default" };
const demo = { NODE_ENV: "test", LUDI_CALENDAR_REORGANIZATION_EMULATOR_WRITE: "1", FIREBASE_ADMIN_PROJECT_ID: "demo-ludi-calendar-c4", GCLOUD_PROJECT: "demo-ludi-calendar-c4", GOOGLE_CLOUD_PROJECT: "demo-ludi-calendar-c4", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-ludi-calendar-c4", NEXT_PUBLIC_USE_FIREBASE_EMULATORS: "true", FIRESTORE_EMULATOR_HOST: "127.0.0.1:18480", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:18490" };
const demoDb = { projectId: "demo-ludi-calendar-c4", databaseId: "default" };

describe("FINAL.2 production admission, no network or writes", () => {
  it("is OFF without explicit production opt-in and accepts only exact value 1", () => {
    for (const value of [undefined, "", "0", "true", "yes", " 1"]) {
      const env = { ...production, [CALENDAR_PRODUCTION_FLAG]: value };
      assert.equal(calendarApplyProductionEnabled(env), false);
      assert.equal(calendarApplyWriteEnabled(env, db), false);
    }
  });
  it("admits the correctly identified named production database only in production", () => {
    assert.equal(calendarApplyProductionEnabled(production), true);
    assert.equal(calendarApplyWriteEnabled(production, db), true);
    assert.equal(calendarApplyWriteEnabled({ ...production, VERCEL_TARGET_ENV: undefined, NEXT_PUBLIC_USE_FIREBASE_EMULATORS: "false" }, db), true);
    assert.equal(calendarApplyEmulatorEnabled(production), false);
  });
  it("denies previews, custom target environments and local production builds", () => {
    for (const patch of [{ VERCEL: undefined }, { VERCEL: "0" }, { VERCEL_ENV: undefined }, { VERCEL_ENV: "preview" }, { VERCEL_TARGET_ENV: "preview" }, { VERCEL_TARGET_ENV: "staging" }, { NODE_ENV: "development" }, { NODE_ENV: "test" }])
      assert.equal(calendarApplyWriteEnabled({ ...production, ...patch }, db), false);
  });
  it("denies missing or mismatched public/admin/cloud project IDs", () => {
    for (const patch of [{ FIREBASE_ADMIN_PROJECT_ID: undefined }, { FIREBASE_ADMIN_PROJECT_ID: "other" }, { NEXT_PUBLIC_FIREBASE_PROJECT_ID: undefined }, { NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-test" }, { GCLOUD_PROJECT: "other" }, { GOOGLE_CLOUD_PROJECT: "other" }])
      assert.equal(calendarApplyWriteEnabled({ ...production, ...patch }, db), false);
  });
  it("denies emulator, mixed and demo configurations even with a production flag", () => {
    for (const patch of [{ FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080" }, { FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099" }, { FIREBASE_EMULATOR_HUB: "localhost:4400" }, { NEXT_PUBLIC_USE_FIREBASE_EMULATORS: "true" }, { NEXT_PUBLIC_USE_FIREBASE_EMULATORS: "unexpected" }, { LUDI_C4_ISOLATED: "1" }, { LUDI_CALENDAR_REORGANIZATION_EMULATOR_WRITE: "1" }, { LUDI_PLAYER_MERGE_V3_DEMO: "true" }, { LUDI_PLAYER_MERGE_V3_I5_DEMO: "true" }, { LUDI_FINAL_STAGE_LOCAL_UI: "true" }, { LUDI_FINAL_STAGE_CUTOVER_DEMO: "true" }])
      assert.equal(calendarApplyWriteEnabled({ ...production, ...patch }, db), false);
  });
  it("denies wrong actual SDK projects, default-database fallback and missing properties", () => {
    for (const candidate of [demoDb, { ...db, databaseId: "(default)" }, { ...db, databaseId: "other" }, { projectId: "ludi-os" }, { databaseId: "default" }, {}])
      assert.equal(calendarApplyWriteEnabled(production, candidate), false);
  });
  it("fails closed if SDK identity cannot be read", () => {
    assert.equal(calendarApplyWriteEnabled(production, { get projectId() { throw new Error("unavailable"); }, databaseId: "default" }), false);
  });
  it("keeps the original isolated emulator path and binds it to the real demo database", () => {
    assert.equal(calendarApplyEmulatorEnabled(demo), true);
    assert.equal(calendarApplyWriteEnabled(demo, demoDb), true);
    assert.equal(calendarApplyWriteEnabled(demo, db), false);
    assert.equal(calendarApplyWriteEnabled(demo, { ...demoDb, databaseId: "(default)" }), false);
    assert.equal(calendarApplyWriteEnabled({ ...demo, LUDI_CALENDAR_REORGANIZATION_EMULATOR_WRITE: undefined }, demoDb), false);
  });
  it("does not make the demo path accept a production runtime or production database", () => {
    assert.equal(calendarApplyWriteEnabled({ ...demo, NODE_ENV: "production", [CALENDAR_PRODUCTION_FLAG]: "1" }, demoDb), false);
    assert.equal(calendarApplyWriteEnabled({ ...demo, VERCEL: "1", VERCEL_ENV: "production" }, demoDb), false);
    assert.equal(calendarApplyWriteEnabled(production, demoDb), false);
  });
});
