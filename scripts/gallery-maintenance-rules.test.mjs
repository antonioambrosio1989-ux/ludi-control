import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc } from 'firebase/firestore';

// Refuse to run unless explicitly connected to the LOCAL emulator and demo project.
const projectId='demo-ludi-gallery-maintenance';
const raw=process.env.FIRESTORE_EMULATOR_HOST;
if(!raw)throw new Error('Eseguire esclusivamente tramite firebase emulators:exec (progetto demo).');
const url=new URL(`http://${raw}`);
if(!['127.0.0.1','localhost','[::1]'].includes(url.hostname))throw new Error('Emulatore non locale: test interrotto.');
if(process.env.GCLOUD_PROJECT&&process.env.GCLOUD_PROJECT!==projectId)throw new Error('Progetto non demo: test interrotto.');
test('Firestore: competition lock is server-only and prevents season mutations',async()=>{
 const env=await initializeTestEnvironment({projectId,firestore:{host:url.hostname.replace(/^\[|\]$/g,''),port:Number(url.port),rules:await readFile('firestore.rules','utf8')}});
 try{
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async context=>{
   const db=context.firestore();
   await setDoc(doc(db,'admins','maintenance-test-admin'),{active:true});
   await setDoc(doc(db,'seasons','old'),{competitionId:'league-one',status:'completed',isCurrent:false,startYear:2026});
   await setDoc(doc(db,'seasons','next'),{competitionId:'league-one',status:'active',isCurrent:true,startYear:2027});
   await setDoc(doc(db,'seasons','other'),{competitionId:'championship',status:'active',isCurrent:true,startYear:2026});
   await setDoc(doc(db,'galleryMaintenanceLocks','league-one'),{albumId:'album-1'});
  });
  const db=env.authenticatedContext('maintenance-test-admin').firestore();
  await assertSucceeds(getDoc(doc(db,'seasons','old')));
  await assertFails(updateDoc(doc(db,'seasons','old'),{status:'draft'}));
  await assertFails(updateDoc(doc(db,'seasons','next'),{isCurrent:false}));
  await assertFails(deleteDoc(doc(db,'seasons','old')));
  await assertFails(setDoc(doc(db,'seasons','new'),{competitionId:'league-one',status:'draft'}));
  await assertFails(updateDoc(doc(db,'seasons','other'),{competitionId:'league-one'}));
  await assertSucceeds(updateDoc(doc(db,'seasons','other'),{name:'Championship'}));
  await assertFails(getDoc(doc(db,'galleryMaintenanceLocks','league-one')));
  await assertFails(deleteDoc(doc(db,'galleryMaintenanceLocks','league-one')));
  await assertFails(setDoc(doc(db,'galleryMaintenanceConfig','global'),{enabled:true}));
  await assertFails(setDoc(doc(db,'galleryMaintenanceRuns','test'),{status:'completed'}));
  await assertFails(setDoc(doc(db,'galleryMaintenanceTombstones','album-1'),{deleted:true}));
  await env.withSecurityRulesDisabled(async context=>{await deleteDoc(doc(context.firestore(),'galleryMaintenanceLocks','league-one'));});
  await assertSucceeds(updateDoc(doc(db,'seasons','old'),{status:'draft'}));
  const user=env.authenticatedContext('not-admin').firestore();
  await assertFails(updateDoc(doc(user,'seasons','other'),{name:'Forbidden'}));
  assert.ok(true);
 }finally{await env.clearFirestore();await env.cleanup();}
});
