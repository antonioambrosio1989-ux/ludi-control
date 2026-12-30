import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { readPublicationFixture, resolvePublicationFixture } from "../src/services/match/PublicationJobPresentation.ts";

const id = "reorg-" + "a".repeat(64) + "-5";
const seasonId = "league-one_2026-27";
const teams = new Map([
  ["sheffield-wednesday", { id: "sheffield-wednesday", name: "Sheffield Wednesday", aliasName: "Sheffield Wed", logoUrl: "/sheffield.png" }],
  ["doncaster-rovers", { id: "doncaster-rovers", name: "Doncaster Rovers" }],
]);
const job = { phase: "regular", seasonId, matchId: id };
const raw = { seasonId, homeTeamId: "sheffield-wednesday", awayTeamId: "doncaster-rovers" };
const fixture = readPublicationFixture(id, raw);
const byPhase = { regular: new Map([[id, fixture]]), final: new Map() };

test("N22 long ID resolves to real club names and available logo", () => {
  const resolved = resolvePublicationFixture(job, byPhase, teams);
  assert.equal(resolved.home.name, "Sheffield Wed");
  assert.equal(resolved.home.logoUrl, "/sheffield.png");
  assert.equal(resolved.away.name, "Doncaster Rovers");
});
test("final and regular are isolated even with the same match ID", () => {
  assert.equal(resolvePublicationFixture({...job, phase:"final"}, byPhase, teams), null);
  const final = new Map([[id, readPublicationFixture(id, {...raw, displayInverted:true})]]);
  assert.equal(resolvePublicationFixture({...job, phase:"final"}, {...byPhase, final}, teams).home.name, "Sheffield Wed");
});
test("season mismatch and missing fixture do not guess club names", () => {
  assert.equal(resolvePublicationFixture({...job, seasonId:"other"}, byPhase, teams), null);
  assert.equal(resolvePublicationFixture({...job, matchId:"missing"}, byPhase, teams), null);
  assert.equal(resolvePublicationFixture(job, { ...byPhase, regular: new Map([[id, readPublicationFixture(id, {seasonId})]]) }, teams), null);
});
test("visual inversion matches regular fixture without mutating input", () => {
  const inverted = readPublicationFixture(id, {...raw, displayInverted:true});
  const result = resolvePublicationFixture(job, {...byPhase, regular:new Map([[id,inverted]])}, teams);
  assert.equal(result.home.id, "doncaster-rovers");
  assert.equal(result.away.id, "sheffield-wednesday");
  assert.equal(inverted.homeTeamId, "sheffield-wednesday");
});
test("unavailable team metadata has safe fallback", () => {
  const result = resolvePublicationFixture(job, byPhase, new Map());
  assert.equal(result.home.name, "Squadra di casa");
  assert.equal(result.away.name, "Squadra ospite");
});
const source = readFileSync(new URL("../components/admin/processing/PublicationJobsScreen.tsx",import.meta.url), "utf8").replace(/\r\n/g,"\n");
test("responsive grid and long diagnostic details", () => {
  assert.match(source, /grid-cols-1 gap-4 xl:grid-cols-2 2xl:grid-cols-3/);
  assert.match(source, /minmax\(0,1fr\)_auto_minmax\(0,1fr\)/);
  assert.match(source, /<details[\s\S]*?<summary[^>]*>ID partita<\/summary>[\s\S]*?overflow-wrap:anywhere[^>]*>\{job.matchId\}/);
  assert.doesNotMatch(source, /Partita \{job.matchId\}/);
  assert.match(source, /where\("seasonId", "==", seasonId\)/);
});
test("job recovery routines, callback, and button authorization remain unchanged", () => {
  const originalRecovery = source.slice(source.indexOf("async function loadPublishedReportVersion"),source.indexOf("// Presentation only"));
  assert.equal(createHash("sha256").update(originalRecovery).digest("hex"), "5ac411b4b7865ca651fe489850d5514d1eea38a5d5f1282efed884702376a8c9");
  const handler = source.slice(source.indexOf("  async function retryJob("),source.indexOf("  return (\n    <AppShell>"));
  assert.equal(createHash("sha256").update(handler).digest("hex"), "89a54aff14ef705e96aefe02fc16bccf951fe6b2852e39e38ba230e290f5fc88");
  assert.match(source, /const canRetry = job.status !== "completed"/);
  assert.match(source, /disabled=\{Boolean\(retryingJobId\)\}/);
  assert.match(source, /onClick=\{\(\) => void retryJob\(job\)\}/);
});
