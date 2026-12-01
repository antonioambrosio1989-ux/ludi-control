import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, writeBatch, serverTimestamp } from 'firebase/firestore';

const projectId = 'demo-ludi-player-merge-rules';
const host = process.env.FIRESTORE_EMULATOR_HOST || '';
const match = /^(127\.0\.0\.1|localhost):(\d+)$/.exec(host);
if (!match || process.env.GCLOUD_PROJECT !== projectId) throw new Error('Solo emulatore locale demo autorizzato');

test('V3-D2A: client writes freeze globally, reads and existing rules remain intact', async () => {
  const env = await initializeTestEnvironment({ projectId, firestore: {
    host: match[1], port: Number(match[2]), rules: await readFile('firestore.rules', 'utf8')
  }});
  const seed = async (path, data) => env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), path), data));
  const remove = async path => env.withSecurityRulesDisabled(ctx => deleteDoc(doc(ctx.firestore(), path)));
  try {
    await env.clearFirestore();
    await seed('admins/admin', {active:true});
    await seed('players/p', {firstName:'Demo'});
    await seed('seasonPlayers/r', {playerId:'p', seasonId:'s', teamId:'t', role:'Difensore', shirtNumber:9, status:'active'});
    await seed('matchReports/m', {status:'published', playerId:'p'});
    await seed('finalStageMatchReports/f', {status:'published', playerId:'p'});
    await seed('matchReports/m/versions/1', {version:1});
    await seed('finalStageMatchReports/f/versions/1', {version:1});
    await seed('disciplinaryRecords/d', {playerId:'p'});
    await seed('playerMergeAudits/a', {status:'completed'});
    await seed('playerMergeAudits/a/playerMergeBackupDocuments/0', {private:true});
    const admin = env.authenticatedContext('admin').firestore();
    const user = env.authenticatedContext('user').firestore();
    const guest = env.unauthenticatedContext().firestore();
    const pref = () => ({notificationsEnabled:true, notificationPreferences:{matchday:true,matchReports:true,ludisWeek:true,calendar:true},favoritePlayers:[{competitionId:'c',playerId:'p'}],createdAt:serverTimestamp(),updatedAt:serverTimestamp()});
    await assertSucceeds(updateDoc(doc(admin,'players/p'),{firstName:'Before'}));
    await assertSucceeds(updateDoc(doc(admin,'seasonPlayers/r'),{shirtNumber:10}));
    await assertFails(updateDoc(doc(admin,'seasonPlayers/r'),{teamId:'other'}));
    await assertFails(updateDoc(doc(user,'players/p'),{firstName:'Forbidden'}));
    await assertFails(setDoc(doc(admin,'playerMergeLocks/global'),{token:'fake'}));
    await assertFails(setDoc(doc(admin,'playerMergeAutomationLocks/fake'),{token:'fake'}));
    await seed('playerMergeAutomationLocks/server',{token:'server-only'});
    for (const client of [admin,user,guest]) {
      await assertFails(getDoc(doc(client,'playerMergeAutomationLocks/server')));
      await assertFails(deleteDoc(doc(client,'playerMergeAutomationLocks/server')));
    }
    await remove('playerMergeAutomationLocks/server');
    await seed('playerMergeRecoveryAudits/server',{reason:'operator-confirmed-stopped'});
    for (const client of [admin,user,guest]) {
      await assertFails(getDoc(doc(client,'playerMergeRecoveryAudits/server')));
      await assertFails(updateDoc(doc(client,'playerMergeRecoveryAudits/server'),{reason:'forged'}));
      await assertFails(deleteDoc(doc(client,'playerMergeRecoveryAudits/server')));
      await assertFails(setDoc(doc(client,'playerMergeRecoveryAudits/forged'),{reason:'forged'}));
    }
    await assertFails(setDoc(doc(admin,'historicalArchiveLocks/global'),{token:'fake'}));
    await seed('historicalArchiveLocks/global',{token:'server-only'});
    await assertFails(getDoc(doc(admin,'historicalArchiveLocks/global')));
    await assertFails(deleteDoc(doc(admin,'historicalArchiveLocks/global')));
    await remove('historicalArchiveLocks/global');
    await assertSucceeds(setDoc(doc(user,'users/user/settings/preferences'),pref()));
    // Even an admin using an old client cannot bypass the new server transaction.
    for (const path of ['matchReports/m','finalStageMatchReports/f','matchReports/m/versions/1','finalStageMatchReports/f/versions/1']) {
      await assertFails(updateDoc(doc(admin,path),{updatedAt:serverTimestamp()}));
      await assertFails(deleteDoc(doc(admin,path)));
    }
    for (const path of ['matchReports/new','finalStageMatchReports/new','matchReportDrafts/regular_new','matchReports/m/versions/2','finalStageMatchReports/f/versions/2']) {
      await assertFails(setDoc(doc(admin,path),{status:'draft'}));
    }
    await assertSucceeds(getDoc(doc(guest,'matchReports/m')));
    await assertSucceeds(getDoc(doc(guest,'finalStageMatchReports/f')));
    await assertSucceeds(getDoc(doc(admin,'matchReports/m/versions/1')));
    await assertFails(getDoc(doc(guest,'matchReports/m/versions/1')));
    await seed('playerMergeLocks/global',{token:'server',action:'apply'});
    await assertSucceeds(getDoc(doc(guest,'players/p')));
    await assertSucceeds(getDoc(doc(guest,'matchReports/m')));
    await assertSucceeds(getDoc(doc(admin,'disciplinaryRecords/d')));
    await assertSucceeds(getDoc(doc(user,'users/user/settings/preferences')));
    for (const path of ['players/p','seasonPlayers/r','matchReports/m','disciplinaryRecords/d']) {
      await assertFails(updateDoc(doc(admin,path),{updatedAt:serverTimestamp()}));
    }
    await assertFails(setDoc(doc(admin,'players/new'),{firstName:'New'}));
    await assertFails(deleteDoc(doc(admin,'players/p')));
    await assertFails(updateDoc(doc(user,'users/user/settings/preferences'),{favoritePlayers:[],updatedAt:serverTimestamp()}));
    await assertFails(updateDoc(doc(admin,'users/user/settings/preferences'),{favoritePlayers:[]}));
    const batch = writeBatch(admin);
    batch.update(doc(admin,'players/p'),{firstName:'Batch'});
    batch.update(doc(admin,'matchReports/m'),{playerId:'other'});
    await assertFails(batch.commit());
    await assertFails(getDoc(doc(admin,'playerMergeLocks/global')));
    await assertFails(deleteDoc(doc(admin,'playerMergeLocks/global')));
    await assertFails(getDoc(doc(admin,'playerMergeAudits/a')));
    await assertFails(getDoc(doc(admin,'playerMergeAudits/a/playerMergeBackupDocuments/0')));
    await assertFails(deleteDoc(doc(admin,'playerMergeAudits/a/playerMergeBackupDocuments/0')));
    await assertFails(setDoc(doc(admin,'matchPublicationJobs/job'),{status:'running'}));
    await assertFails(setDoc(doc(admin,'matchPublicationLocks/s'),{token:'job'}));
    await assertFails(setDoc(doc(admin,'matches/new'),{status:'scheduled'}));
    await remove('playerMergeLocks/global');
    await assertFails(updateDoc(doc(admin,'matchReports/m'),{updatedAt:serverTimestamp()}));
    await assertFails(updateDoc(doc(admin,'finalStageMatchReports/f'),{updatedAt:serverTimestamp()}));
    await seed('playerMergeTombstones/old',{targetPlayerId:'p',version:'v3-d2c2'});
    await assertFails(setDoc(doc(admin,'players/old'),{firstName:'Old'}));
    await assertFails(setDoc(doc(admin,'playerPrivateProfiles/old'),{birthYear:1990}));
    await assertFails(getDoc(doc(admin,'playerMergeTombstones/old')));
    await assertFails(deleteDoc(doc(admin,'playerMergeTombstones/old')));
    await assertFails(setDoc(doc(admin,'playerMergeTombstones/new'),{targetPlayerId:'p'}));
    await assertSucceeds(setDoc(doc(admin,'players/new'),{firstName:'New'}));
    // V3-D2C4A: verify the post-write scalar field, not the document ID.
    for (const root of ['historicalPlayerSeasonStats','disciplinaryRecords','disciplinarySuspensions']) {
      const valid = doc(admin,`${root}/valid`);
      const stale = doc(admin,`${root}/stale`);
      await assertSucceeds(setDoc(valid,{playerId:'p',seasonId:'s'}));
      await assertFails(setDoc(stale,{playerId:'old',seasonId:'s'}));
      await assertFails(setDoc(stale,{seasonId:'s'}));
      await assertFails(updateDoc(valid,{playerId:'old'}));
      await assertSucceeds(updateDoc(valid,{updatedAt:serverTimestamp()}));
      await assertSucceeds(setDoc(doc(admin,`${root}/legacy`),{playerId:'legacy|id',seasonId:'s'}));
      await assertSucceeds(deleteDoc(doc(admin,`${root}/legacy`)));
      await seed(`${root}/stale`,{playerId:'old',seasonId:'s'});
      await assertFails(updateDoc(stale,{updatedAt:serverTimestamp()}));
      await assertSucceeds(deleteDoc(stale));
    }
    const staleFavorites = [{competitionId:'c',playerId:'old'}];
    const preferences = doc(user,'users/user/settings/preferences');
    await assertFails(updateDoc(preferences,{favoritePlayers:staleFavorites,updatedAt:serverTimestamp()}));
    await assertFails(updateDoc(doc(admin,'users/user/settings/preferences'),{favoritePlayers:staleFavorites}));
    const newUser = env.authenticatedContext('new-user').firestore();
    await assertFails(setDoc(doc(newUser,'users/new-user/settings/preferences'),{...pref(),favoritePlayers:staleFavorites}));
    await assertSucceeds(setDoc(doc(newUser,'users/new-user/settings/preferences'),pref()));
    const legacyFavorites = ['p','p2','p3'].map(playerId=>({competitionId:'c',playerId}));
    await seed('users/user/settings/preferences',{...pref(),favoritePlayers:legacyFavorites});
    await assertSucceeds(updateDoc(preferences,{notificationsEnabled:false,updatedAt:serverTimestamp()}));
    await assertSucceeds(updateDoc(preferences,{favoritePlayers:[],updatedAt:serverTimestamp()}));
    const mixed = writeBatch(admin);
    mixed.update(doc(admin,'disciplinaryRecords/valid'),{playerId:'p',counter:1});
    mixed.set(doc(admin,'historicalPlayerSeasonStats/invalid'),{playerId:'old',seasonId:'s'});
    await assertFails(mixed.commit());
    if ((await getDoc(doc(admin,'disciplinaryRecords/valid'))).data().counter !== undefined)
      throw new Error('Atomic batch partially committed');
    // D2C4B2: preserve legacy/custom Hall of Fame items but reject merged player IDs.
    for (const [id, data] of Object.entries({valid:{playerId:'p'}, team:{playerId:null}, custom:{}, legacy:{playerId:''}})) {
      await assertSucceeds(setDoc(doc(admin,`hallOfFame/${id}`),{status:'published',...data}));
      await assertSucceeds(getDoc(doc(guest,`hallOfFame/${id}`)));
    }
    await assertFails(setDoc(doc(admin,'hallOfFame/stale'),{status:'published',playerId:'old'}));
    await assertFails(updateDoc(doc(admin,'hallOfFame/valid'),{playerId:'old'}));
    await assertFails(updateDoc(doc(admin,'hallOfFame/valid'),{playerId:' old '}));
    await assertSucceeds(setDoc(doc(admin,'hallOfFame/legacy-id'),{status:'published',playerId:'legacy|id'}));
    await assertFails(updateDoc(doc(user,'hallOfFame/valid'),{playerId:'p'}));
    await seed('hallOfFame/stale',{status:'published',playerId:'old'});
    await assertFails(updateDoc(doc(admin,'hallOfFame/stale'),{updatedAt:serverTimestamp()}));
    await assertSucceeds(deleteDoc(doc(admin,'hallOfFame/stale')));
    await seed('matchweekAwards/s-mw1',{status:'published',seasonId:'s',matchweek:1});
    await assertSucceeds(getDoc(doc(guest,'matchweekAwards/s-mw1')));
    await assertFails(setDoc(doc(admin,'matchweekAwards/s-mw2'),{status:'draft',seasonId:'s',matchweek:2}));
    await assertFails(updateDoc(doc(admin,'matchweekAwards/s-mw1'),{confirmedMvpPlayerId:'old'}));
    await assertFails(updateDoc(doc(admin,'matchweekAwards/s-mw1'),{confirmedMvpPlayerId:'p'}));
    await assertSucceeds(deleteDoc(doc(admin,'matchweekAwards/s-mw1')));
    await seed('hallOfChampions/champion',{roster:[{playerId:'p'}]});
    await assertSucceeds(getDoc(doc(guest,'hallOfChampions/champion')));
    await assertFails(setDoc(doc(admin,'hallOfChampions/new'),{roster:[{playerId:'p'}]}));
    await assertFails(updateDoc(doc(admin,'hallOfChampions/champion'),{roster:[{playerId:'old'}]}));
    await assertFails(updateDoc(doc(admin,'hallOfChampions/champion'),{seasonName:'2026/27'}));
    await assertFails(deleteDoc(doc(admin,'hallOfChampions/champion')));
    await assertFails(setDoc(doc(user,'hallOfChampions/new'),{roster:[]}));
    await remove('playerMergeTombstones/old');
    await assertSucceeds(setDoc(doc(admin,'disciplinaryRecords/old-restored'),{playerId:'old',seasonId:'s'}));
    await assertSucceeds(updateDoc(preferences,{favoritePlayers:staleFavorites,updatedAt:serverTimestamp()}));
    await assertSucceeds(setDoc(doc(admin,'players/old'),{firstName:'Restored'}));
    await assertSucceeds(updateDoc(doc(admin,'players/p'),{firstName:'After'}));
    await assertSucceeds(updateDoc(doc(admin,'seasonPlayers/r'),{shirtNumber:11}));
    await assertSucceeds(updateDoc(doc(user,'users/user/settings/preferences'),{favoritePlayers:[],updatedAt:serverTimestamp()}));
    await assertFails(updateDoc(doc(user,'players/p'),{firstName:'Forbidden'}));
    await assertFails(updateDoc(doc(admin,'seasonPlayers/r'),{teamId:'other'}));
  } finally { await env.clearFirestore(); await env.cleanup(); }
});
