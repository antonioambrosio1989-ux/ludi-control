import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isPresidentWebLineupGuest, mayCreateProfileOnTemporaryApproval, resolveLineupIdentity } from "../src/services/player/lineupGuestIdentity.ts";

const id = "guest_web_" + "a1".repeat(16);
const existing = {id:"old",competitionId:"c",birthYear:1998};
const newChoice = {kind:"new",birthYear:2000};
test("N18: only real server-generated guest IDs are classified as president guests", () => {
  assert.equal(isPresidentWebLineupGuest(id),true);
  for (const invalid of ["guest_web_fake","guest_web_"+"a".repeat(33),"guest_existing","new_abc",null,undefined])
    assert.equal(isPresidentWebLineupGuest(invalid),false);
});
test("N18: explicit new homonym approval cannot create a profile", () => {
  const resolved = resolveLineupIdentity([existing],"c",null,newChoice,2026);
  assert.equal(resolved.kind,"new");
  assert.equal(mayCreateProfileOnTemporaryApproval(id,resolved,newChoice),false);
  assert.equal(mayCreateProfileOnTemporaryApproval("guest_legacy",resolved,newChoice),true);
});
test("N18: no-match approval and existing profile choice remain match-only", () => {
  const normal = resolveLineupIdentity([],"c",null,undefined,2026);
  assert.equal(mayCreateProfileOnTemporaryApproval(id,normal,undefined),false);
  const choice = {kind:"existing",playerId:"old"};
  assert.equal(mayCreateProfileOnTemporaryApproval(id,resolveLineupIdentity([existing],"c",null,choice,2026),choice),false);
  assert.equal(resolveLineupIdentity([existing],"c",null,undefined,2026).kind,"choose");
  assert.throws(()=>resolveLineupIdentity([existing],"c",null,{kind:"new",birthYear:1998},2026));
});
test("N18: actual admin approval uses protected decision and retains explicit roster registration",()=>{
  const route=readFileSync(new URL("../app/api/admin/season-roster-registry/route.ts",import.meta.url),"utf8");
  const section=route.slice(route.indexOf("if (temporaryOnly) {"),route.indexOf("const [identityKey, registryKey, registered, shirts]"));
  assert.match(section,/const createProfile = mayCreateProfileOnTemporaryApproval\(guest.id, resolution, body.identity\)/);
  assert.match(section,/if \(createProfile\) \{ tx.create\(freshPlayerRef, profile\)/);
  assert.match(section,/createProfile \? \[\{path: freshPlayerRef.path/);
  assert.match(section,/approvedGuestIds: approved/);
  assert.doesNotMatch(section,/tx.create\(rosterRef/);
  assert.match(route,/if \(!existingPlayerId\) \{\s*tx.create\(freshPlayerRef, playerData\)/);
  const ui=readFileSync(new URL("../components/admin/AdminManualLineupsCard.tsx",import.meta.url),"utf8");
  assert.match(ui,/Approva per questa partita/);
  assert.match(ui,/nessun nuovo profilo e nessuna iscrizione in rosa/);
  assert.match(ui,/Inserisci in lista/);
});
