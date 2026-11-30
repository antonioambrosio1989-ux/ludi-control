import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expirySuccessor, albumPrefix, validAlbumObject, validPage, executeMaintenanceStep } from '../src/lib/gallery/maintenanceCore.mjs';
const now=1_000_000;
const old={id:'league-one_2026-27',competitionId:'league-one',status:'completed',isCurrent:false,startYear:2026};
const next={id:'league-one_2027-28',competitionId:'league-one',status:'active',isCurrent:true,startYear:2027};
const album={id:'album-1',seasonId:old.id,competitionId:'league-one',status:'published',uploadUntil:now-1};
const p='a'.repeat(64),run='12345678-1234-1234-1234-123456789abc';
const pub=`gallery/published/${album.id}/${run}/${p}/preview.webp`;
const priv=`gallery/staging/${album.id}/${p}/hd.jpg`;
const job={id:'job-1',albumId:album.id,competitionId:album.competitionId,seasonId:old.id,successorId:next.id,phase:'public',objects:0,bytes:0,photos:0};
test('expires only with exactly one current successor in the same competition',()=>{
 assert.equal(expirySuccessor(album,[old,next],now),next.id);
 assert.equal(expirySuccessor({...album,status:'draft'},[old,next],now),next.id);
 for(const seasons of [[old],[old,{...next,status:'draft',isCurrent:false}],[old,{...next,competitionId:'championship'}],[{...old,status:'active',isCurrent:true},next],[old,next,{...next,id:'duplicate'}],[old,{...next,startYear:2028}],[old,{...next,isCurrent:false}]]) assert.equal(expirySuccessor(album,seasons,now),null);
});
test('blocks active uploads, malformed metadata, publication and manual deletion',()=>{
 for(const patch of [{uploadUntil:now+1},{uploadUntil:'invalid'},{uploadUntil:-1},{publicationJob:{}},{deletionJob:{}},{status:'publishing'},{status:'deleting'},{maintenanceJobId:'other'},{id:'../bad'}]) assert.equal(expirySuccessor({...album,...patch},[old,next],now),null);
});
test('resumes only the exact durable job and same successor',()=>{
 const locked={...album,status:'maintenanceDeleting',maintenanceJobId:job.id};
 assert.equal(expirySuccessor(locked,[old,next],now,job.id),next.id);
 assert.equal(expirySuccessor(locked,[old,next],now,'other'),null);
 assert.equal(expirySuccessor(locked,[{...old,status:'draft'},next],now,job.id),null);
});
test('strictly confines deletion to recognized keys in the exact album prefix',()=>{
 assert.equal(albumPrefix('private',album.id),`gallery/staging/${album.id}/`);
 assert.equal(validAlbumObject('public',album.id,pub),true);
 assert.equal(validAlbumObject('private',album.id,priv),true);
 for(const key of [pub.replace('album-1','album-10'),pub.replace('preview.webp','hd.jpg'),pub+'/extra',priv,'outside']) assert.equal(validAlbumObject('public',album.id,key),false);
 assert.throws(()=>albumPrefix('private','../bad'));
 assert.throws(()=>validPage('public',album.id,{objects:[{key:pub,bytes:-1}],truncated:false}));
 assert.throws(()=>validPage('public',album.id,{objects:[{key:pub,bytes:2},{key:pub,bytes:2}],truncated:false}));
 assert.throws(()=>validPage('public',album.id,{objects:[],truncated:true}));
});
function fake(){
 const buckets={public:new Map([[pub,100]]),private:new Map([[priv,200]])};
 let photos=1,ready=true,removeFailure=false;
 const events=[];
 const io={
  async assertReady(){events.push('check');if(!ready)throw Error('locked');},
  async list(kind,prefix){events.push('list:'+kind);return {objects:[...buckets[kind]].filter(([k])=>k.startsWith(prefix)).map(([key,bytes])=>({key,bytes})),truncated:false};},
  async remove(kind,keys){events.push('remove:'+kind);if(removeFailure)throw Error('R2 failure');for(const key of keys)buckets[kind].delete(key);},
  async advance(j,d){events.push('advance');return {done:false,job:{...j,phase:d.phase,objects:j.objects+d.objects,bytes:j.bytes+d.bytes}};},
  async deleteMetadata(j){events.push('metadata');assert.equal(buckets.public.size,0);assert.equal(buckets.private.size,0);if(photos){photos--;return {done:false,job:{...j,photos:j.photos+1}};}return {done:true,job:j};}
 };
 return {io,buckets,events,setReady:v=>{ready=v;},setFailure:v=>{removeFailure=v;}};
}
test('simulated end-to-end expiry removes public and private keys, then metadata, with counters',async()=>{
 const f=fake();let current=job,done=false;
 for(let i=0;i<10&&!done;i++){const r=await executeMaintenanceStep(current,f.io);current=r.job;done=r.done;}
 assert.equal(done,true);assert.equal(current.objects,2);assert.equal(current.bytes,300);assert.equal(current.photos,1);
 assert.ok(f.events.indexOf('remove:public')<f.events.indexOf('remove:private'));
 assert.ok(f.events.indexOf('remove:private')<f.events.indexOf('metadata'));
});
test('interruption before a delete does not advance and retry is safe',async()=>{
 const f=fake();f.setFailure(true);await assert.rejects(executeMaintenanceStep(job,f.io));assert.equal(f.buckets.public.size,1);assert.ok(!f.events.includes('advance'));
 f.setFailure(false);const result=await executeMaintenanceStep(job,f.io);assert.equal(result.job.objects,1);assert.equal(f.buckets.public.size,0);
 const repeated=await executeMaintenanceStep(job,f.io);assert.equal(repeated.job.phase,'private');
});
test('a context change after listing blocks the delete',async()=>{
 const f=fake(),original=f.io.list;f.io.list=async(...args)=>{const page=await original(...args);f.setReady(false);return page;};
 await assert.rejects(executeMaintenanceStep(job,f.io));assert.equal(f.buckets.public.size,1);assert.ok(!f.events.includes('remove:public'));
});
test('late objects are rechecked before deleting metadata',async()=>{
 const f=fake();const result=await executeMaintenanceStep({...job,phase:'metadata'},f.io);assert.equal(result.job.phase,'public');assert.ok(!f.events.includes('metadata'));
});
test('disabled or changed context performs no R2 operations',async()=>{
 const f=fake();f.setReady(false);await assert.rejects(executeMaintenanceStep(job,f.io));assert.deepEqual(f.events,['check']);
});
