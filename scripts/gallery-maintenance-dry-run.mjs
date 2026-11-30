import { cert, initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { S3Client, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { writeFile, mkdir } from 'node:fs/promises';
import { expiryReason, orphanReason } from './gallery-maintenance-policy.mjs';

const env = process.env;
const required = ['FIREBASE_ADMIN_PROJECT_ID','FIREBASE_ADMIN_CLIENT_EMAIL','FIREBASE_ADMIN_PRIVATE_KEY','R2_ENDPOINT','R2_ACCESS_KEY_ID','R2_SECRET_ACCESS_KEY','R2_PUBLIC_BUCKET','R2_PRIVATE_BUCKET'];
for (const name of required) if (!env[name]?.trim()) throw new Error(`Variabile mancante: ${name}`);
if (env.R2_PUBLIC_BUCKET === env.R2_PRIVATE_BUCKET) throw new Error('Bucket non distinti');
if (process.argv.length > 2) throw new Error('Questo script accetta esclusivamente la modalita dry run, senza argomenti.');
const app = initializeApp({credential:cert({projectId:env.FIREBASE_ADMIN_PROJECT_ID,clientEmail:env.FIREBASE_ADMIN_CLIENT_EMAIL,privateKey:env.FIREBASE_ADMIN_PRIVATE_KEY.replace(/\\n/g,'\n')})});
const db=getFirestore(app,'default');
const client=new S3Client({region:'auto',endpoint:env.R2_ENDPOINT,forcePathStyle:true,credentials:{accessKeyId:env.R2_ACCESS_KEY_ID,secretAccessKey:env.R2_SECRET_ACCESS_KEY}});
const now=Date.now();
const num=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0?v:0;
try {
 console.log('=== DRY RUN: NESSUNA SCRITTURA / CANCELLAZIONE ===');
 const [ss,aa]=await Promise.all([db.collection('seasons').get(),db.collection('galleryAlbums').get()]);
 const seasons=ss.docs.map(d=>({...d.data(),id:d.id}));
 const albums=new Map(aa.docs.map(d=>[d.id,{...d.data(),id:d.id}]));
 const photos=new Map();
 for(const a of aa.docs){const p=await a.ref.collection('photos').select().get();photos.set(a.id,new Set(p.docs.map(d=>d.id)));}
 const report={mode:'DRY_RUN',at:new Date(now).toISOString(),projectId:env.FIREBASE_ADMIN_PROJECT_ID,competitions:Object.create(null),buckets:{},expiredAlbums:[],possibleOrphans:[],unknownObjects:0};
 const getStats=id=>report.competitions[id]??=( {albums:0,published:0,photos:0,privateBytes:0,publicBytes:0} );
 for(const a of albums.values()){
  const s=getStats(typeof a.competitionId==='string'?a.competitionId:'NON_ATTRIBUITO');s.albums++;s.published+=Number(a.status==='published');s.photos+=photos.get(a.id).size;
  const successor=expiryReason(a,seasons,now);
  if(successor)report.expiredAlbums.push({albumId:a.id,competitionId:a.competitionId,seasonId:a.seasonId,successor,photoCount:photos.get(a.id).size,metadataBytes:num(a.storageBytes)+num(a.publicStorageBytes)});
 }
 for(const [kind,Bucket] of [['private',env.R2_PRIVATE_BUCKET],['public',env.R2_PUBLIC_BUCKET]]){
  const totals={objects:0,bytes:0};report.buckets[kind]=totals;
  let token;
  do {
   const page=await client.send(new ListObjectsV2Command({Bucket,ContinuationToken:token,MaxKeys:1000}));
   for(const item of page.Contents??[]){
    const key=item.Key??'',bytes=num(item.Size);totals.objects++;totals.bytes+=bytes;
    const match=key.match(kind==='private'?/^gallery\/staging\/([\w-]+)\//:/^gallery\/published\/([\w-]+)\//);
    const album=match&&albums.get(match[1]);
    if(!album)report.unknownObjects++;
    const s=getStats(album?.competitionId||'NON_ATTRIBUITO');s[kind+'Bytes']+=bytes;
    const reason=orphanReason({key,kind,modified:item.LastModified?.getTime()},albums,photos,now);
    if(reason)report.possibleOrphans.push({kind,key,bytes,reason});
   }
   token=page.IsTruncated?page.NextContinuationToken:undefined;
   if(page.IsTruncated&&!token)throw new Error('Paginazione R2 incompleta');
  }while(token);
 }
 const bytes=Object.values(report.buckets).reduce((sum,b)=>sum+b.bytes,0);
 report.totalBytes=bytes;report.storageEstimateUSD=Math.max(0,Math.ceil(bytes/1e9)-10)*0.015;
 console.table(Object.entries(report.competitions).map(([competition,s])=>({competition,albums:s.albums,published:s.published,photos:s.photos,privateMB:(s.privateBytes/1e6).toFixed(2),publicMB:(s.publicBytes/1e6).toFixed(2)})));
 console.log('Totale R2 (GB):',(bytes/1e9).toFixed(4));
 console.log('Stima storage mensile USD a pieno carico:',report.storageEstimateUSD.toFixed(3));
 console.log('Album candidati alla scadenza:',report.expiredAlbums.length);
 console.log('Possibili oggetti orfani:',report.possibleOrphans.length);
 console.log('Oggetti non attribuiti:',report.unknownObjects);
 await mkdir('.ludi-gallery-reports',{recursive:true});
 const path=`.ludi-gallery-reports/dry-run-${new Date(now).toISOString().replace(/[:.]/g,'-')}.json`;
 await writeFile(path,JSON.stringify(report,null,2),{flag:'wx'});
 console.log('Report locale:',path,'(non pubblicare su GitHub)');
 console.log('DRY RUN COMPLETATO. NESSUN DATO MODIFICATO.');
}catch(error){console.error('DRY RUN FALLITO:',error instanceof Error?error.name:'Unknown');process.exitCode=1;}
finally{client.destroy();await deleteApp(app);}
