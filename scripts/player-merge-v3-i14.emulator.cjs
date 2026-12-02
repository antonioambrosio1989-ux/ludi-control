/* eslint-disable @typescript-eslint/no-require-imports */
'use strict';
const assert = require('node:assert/strict');
const {test, after} = require('node:test');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const projectId = 'demo-ludi-player-merge-v3';
if (process.env.GCLOUD_PROJECT !== projectId || process.env.GOOGLE_CLOUD_PROJECT !== projectId || process.env.FIRESTORE_EMULATOR_HOST !== '127.0.0.1:8188') throw new Error('DEMO LOCALE OBBLIGATORIO');
Object.assign(process.env,{NODE_ENV:'test',LUDI_PLAYER_MERGE_ENABLED:'true',LUDI_PLAYER_MERGE_V3_DEMO:'true',LUDI_PLAYER_MERGE_V3_I5_DEMO:'true'});
const control = path.resolve(__dirname,'..','ludi-lineup-notifications');
const os = path.resolve(__dirname,'..','..','ludi-os','functions');
const c = require(path.join(control,'player-merge-shadow.js'));
const o = require(path.join(os,'lib','playerMergeShadowIndex.js'));
const h = require(path.join(os,'lib','indexedLineupWrites.js'));
const {createRequire} = require('node:module');
const cr=createRequire(path.join(control,'package.json')), or=createRequire(path.join(os,'package.json'));
const ca=cr('firebase-admin/app'), cf=cr('firebase-admin/firestore');
const oa=or('firebase-admin/app'), of=or('firebase-admin/firestore');
const appC = ca.initializeApp({projectId},'i14-control');
const appO = oa.initializeApp({projectId},'i14-os');
const dc = cf.getFirestore(appC,'default');
const d = of.getFirestore(appO,'default');
const tag = randomUUID();
const p = `player_${tag}`, q = `other_${tag}`;
const a = `lineupRosterSuggestions/i14_${tag}`, b = `matchLineups/i14_${tag}`;
const rev = d.doc(o.SHADOW_REVISION_PATH);
const row = s => d.collection(o.SHADOW_ROWS).doc(o.shadowRowId(s));
const epoch = async()=> (await rev.get()).get('epoch') ?? 0;
async function writeControl(s, data, expected) {
  await dc.runTransaction(async tx=>{
    const ctx = await c.prepareShadowIndex(dc,tx,expected);
    c.stageShadowIndex(dc,tx,ctx,[{path:s,after:data}]);
    tx.set(dc.doc(s),data);
  });
}
async function check(s) {
  const [doc,r] = await Promise.all([d.doc(s).get(),row(s).get()]);
  assert.ok(doc.exists && r.exists);
  assert.ok(doc.updateTime.isEqual(r.updateTime));
  assert.equal(r.get('coverage'),'partial'); assert.equal(r.get('authorization'),false);
  assert.equal(r.get('documentPath'),s);
}
after(async()=>{ await Promise.all([dc.terminate(),d.terminate()]); await Promise.all([ca.deleteApp(appC),oa.deleteApp(appO)]); });
test('I14 cross-runtime: parity, shared epoch, concurrency, stale preview, drift, fail-closed and disabled shadow',async t=>{
  await t.test('both SDK modules agree on key extraction and gate',()=>{
    assert.equal(c.SHADOW_REVISION_PATH,o.SHADOW_REVISION_PATH); assert.equal(c.SHADOW_ROWS,o.SHADOW_ROWS);
    assert.equal(c.shadowRowId(a),o.shadowRowId(a));
    const sample={nested:[{playerId:p},{[q]:true}],label:'prefix_'+q};
    assert.deepEqual(c.collectShadowPlayerKeys(a,sample,[p,q]),o.collectShadowPlayerKeys(a,sample,[p,q]));
    assert.deepEqual(c.collectShadowPathKeys(a),o.collectShadowPathKeys(a));
    assert.equal(c.shadowIndexEnabled(dc),true); assert.equal(o.shadowIndexEnabled(d),true);
  });
  await t.test('concurrent independent writers share revision and diagnostic lookup',async()=>{
    const e=await epoch();
    await Promise.all([writeControl(a,{playerId:p}),h.indexedLineupSet(d,d.doc(b),{players:[p]})]);
    assert.equal(await epoch(),e+2); assert.equal(await c.readShadowRevision(dc),e+2);
    await check(a); await check(b);
    const r=await o.lookupShadowReferences(d,p);
    assert.deepEqual(r.paths,[a,b].sort()); assert.equal(r.authorization,false); assert.equal(r.coverage,'partial');
  });
  await t.test('OS update invalidates Control preview, without partial writes',async()=>{
    const e=await epoch();
    await h.indexedLineupSet(d,d.doc(b),{players:[q]},{merge:true});
    await assert.rejects(writeControl(a,{playerId:q},e),/SHADOW_STALE_PREVIEW/);
    assert.equal(await epoch(),e+1); assert.equal((await d.doc(a).get()).get('playerId'),p);
    assert.deepEqual((await o.lookupShadowReferences(d,p)).paths,[a]); await check(a); await check(b);
  });
  await t.test('bypass and drift never confer authorization',async()=>{
    const bypass=`lineupRequests/bypass_${tag}`;
    await d.doc(bypass).set({playerId:q});
    const r=await o.lookupShadowReferences(d,q);
    assert.deepEqual(r.paths,[b]); assert.equal(r.authorization,false); assert.equal(r.coverage,'partial');
    await d.doc(b).update({marker:'bypass'});
    await assert.rejects(o.lookupShadowReferences(d,q),/SHADOW_INDEX_DRIFT/);
    await h.indexedLineupSet(d,d.doc(b),{players:[q],marker:'repaired'});
    await check(b); await d.doc(bypass).delete();
  });
  await t.test('corrupt revision rejected by both writers; lock blocks OS writer',async()=>{
    const before=(await rev.get()).data();
    await rev.update({authorization:true});
    try {
      await assert.rejects(writeControl(a,{playerId:q}),/SHADOW_REVISION_INVALID/);
      await assert.rejects(h.indexedLineupDelete(d,d.doc(b)),/SHADOW_REVISION_INVALID/);
      assert.equal((await d.doc(a).get()).get('playerId'),p); assert.ok((await d.doc(b).get()).exists);
    } finally {await rev.set(before);}
    const lock=d.doc('playerMergeLocks/global'); await lock.create({demo:true});
    try {await assert.rejects(h.indexedLineupDelete(d,d.doc(b)),/PLAYER_MERGE_BUSY/);} finally {await lock.delete();}
    await h.indexedLineupDelete(d,d.doc(b)); assert.equal((await row(b).get()).exists,false); assert.equal((await d.doc(b).get()).exists,false);
  });
  await t.test('disabled shadow creates no metadata even in demo database',async()=>{
    const e=await epoch(), s=`lineupRequests/disabled_${tag}`;
    process.env.LUDI_PLAYER_MERGE_V3_I5_DEMO='false';
    try {
      assert.equal(c.shadowIndexEnabled(dc),false); assert.equal(o.shadowIndexEnabled(d),false);
      await h.indexedLineupSet(d,d.doc(s),{playerId:p});
      assert.ok((await d.doc(s).get()).exists); assert.equal((await row(s).get()).exists,false); assert.equal(await epoch(),e);
    } finally {process.env.LUDI_PLAYER_MERGE_V3_I5_DEMO='true';}
  });
});
