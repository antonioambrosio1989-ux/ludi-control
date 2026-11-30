import "server-only";
import { NextRequest } from "next/server";
import { S3Client, ListObjectsV2Command } from "@aws-sdk/client-s3";
import type { QueryDocumentSnapshot } from "firebase-admin/firestore";
import { adminDb } from "@/src/lib/firebaseAdmin";
import { requireAdminApi } from "@/src/lib/requireAdminApi";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
const reply = (data: object, status = 200) => Response.json(data, {status, headers: {"Cache-Control":"no-store"}});
export async function GET(request: NextRequest) {
  try { await requireAdminApi(request); } catch { return reply({error:"Accesso amministratore richiesto."},403); }
  const {R2_PRIVATE_BUCKET:privateBucket,R2_PUBLIC_BUCKET:publicBucket,R2_ENDPOINT:endpoint,R2_ACCESS_KEY_ID:accessKeyId,R2_SECRET_ACCESS_KEY:secretAccessKey}=process.env;
  if(!privateBucket||!publicBucket||privateBucket===publicBucket||!endpoint||!accessKeyId||!secretAccessKey) return reply({error:"Configurazione R2 incompleta."},500);
  const client=new S3Client({region:"auto",endpoint,forcePathStyle:true,credentials:{accessKeyId,secretAccessKey},maxAttempts:2});
  try {
    const now=Date.now();
    const [seasons,albums]=await Promise.all([adminDb.collection("seasons").get(),adminDb.collection("galleryAlbums").get()]);
    const rows=new Map<string,{competition:string;albums:number;published:number;photos:number;privateBytes:number;publicBytes:number}>();
    function stats(competition:string){let row=rows.get(competition);if(!row){row={competition,albums:0,published:0,photos:0,privateBytes:0,publicBytes:0};rows.set(competition,row);}return row;}
    const seasonMap=new Map(seasons.docs.map(s=>[s.id,s]));
    const albumMap=new Map(albums.docs.map(a=>[a.id,a]));
    const photoMap=new Map<string,Set<string>>();
    const expired:{albumId:string;competition:string;seasonId:string;successor:string}[]=[];
    const available=(a:QueryDocumentSnapshot)=>["draft","published"].includes(a.get("status"))&&!a.get("deletionJob")&&!a.get("publicationJob")&&Number(a.get("uploadUntil")??0)<=now;
    for(const a of albums.docs){
      const competition=String(a.get("competitionId")||"NON_ATTRIBUITO"),row=stats(competition);
      const photos=await a.ref.collection("photos").select().get();photoMap.set(a.id,new Set(photos.docs.map(p=>p.id)));
      row.albums++;row.published+=Number(a.get("status")==="published");row.photos+=photos.size;
      const seasonId=String(a.get("seasonId")??""),old=seasonMap.get(seasonId);
      const active=seasons.docs.filter(s=>s.get("competitionId")===competition&&s.get("status")==="active"&&s.get("isCurrent")===true);
      if(old&&old.get("competitionId")===competition&&old.get("status")==="completed"&&old.get("isCurrent")===false&&active.length===1&&Number.isInteger(old.get("startYear"))&&old.get("startYear")>=1900&&active[0].get("startYear")===old.get("startYear")+1&&active[0].id!==old.id&&available(a)) expired.push({albumId:a.id,competition,seasonId,successor:active[0].id});
    }
    let totalBytes=0,unknownObjects=0,possibleOrphans=0,objects=0;
    for(const kind of ["private","public"] as const){
      const Bucket=kind==="private"?privateBucket:publicBucket;
      let token:string|undefined;
      do {
        const page=await client.send(new ListObjectsV2Command({Bucket,ContinuationToken:token,MaxKeys:1000}));
        for(const item of page.Contents??[]){
          const key=item.Key??"",bytes=item.Size??0;totalBytes+=bytes;objects++;
          const prefix=key.match(kind==="private"?/^gallery\/staging\/([\w-]+)\//:/^gallery\/published\/([\w-]+)\//);
          const a=prefix?albumMap.get(prefix[1]):undefined;
          if(!a)unknownObjects++;
          const row=stats(String(a?.get("competitionId")||"NON_ATTRIBUITO"));row[kind==="private"?"privateBytes":"publicBytes"]+=bytes;
          const match=key.match(kind==="private"?/^gallery\/staging\/([\w-]+)\/([a-f0-9]{64})\/(thumb\.webp|preview\.webp|hd\.jpg)$/:/^gallery\/published\/([\w-]+)\/([a-f0-9-]{36})\/([a-f0-9]{64})\/(thumb\.webp|preview\.webp)$/);
          if(!match||!item.LastModified||now-item.LastModified.getTime()<86400000)continue;
          if(!a){possibleOrphans++;continue;}
          if(!available(a))continue;
          if(!photoMap.get(a.id)?.has(match[kind==="private"?2:3])||(kind==="public"&&(a.get("status")==="draft"||(a.get("publicRunId")&&a.get("publicRunId")!==match[2]))))possibleOrphans++;
        }
        token=page.IsTruncated?page.NextContinuationToken:undefined;
        if(page.IsTruncated&&!token)throw new Error("Paginazione R2 incompleta");
      }while(token);
    }
    return reply({mode:"DRY_RUN",at:new Date(now).toISOString(),competitions:[...rows.values()],totalBytes,objects,unknownObjects,possibleOrphans,expired,storageEstimateUSD:Math.max(0,Math.ceil(totalBytes/1e9)-10)*0.015});
  }catch(error){console.error("Gallery maintenance dry run",error instanceof Error?error.name:"Unknown");return reply({error:"Diagnostica non completata. Nessun dato modificato."},500);}finally{client.destroy();}
}
