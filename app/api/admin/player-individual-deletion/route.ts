import "server-only";
import type {NextRequest} from "next/server";
import {createHash} from "node:crypto";
import type {Query} from "firebase-admin/firestore";
import {requireAdminApi} from "@/src/lib/requireAdminApi";
import {adminDb} from "@/src/lib/firebaseAdmin";
import {buildIndividualInspection,INSPECTION_COLLECTIONS,type TeamCheck} from "@/src/services/player/IndividualDeletionInspection";
import type {AuditInventory,AuditRow} from "@/src/services/player/PlayerCleanupReadModel";
import {summarizeIndividualArchiveLocal,type IndividualDeletionArchiveLocal} from "@/src/services/player/IndividualDeletionArchiveProtocol";
export const runtime="nodejs";
export const dynamic="force-dynamic";
import {assertIndividualLegacyGateRetired,INDIVIDUAL_LEGACY_GATE} from "@/src/server/player/IndividualDeletionCooperativeFence";
import {individualOfficialRequest} from "@/src/server/player/IndividualDeletionOfficialRequest";
import {individualExecutionEnabled,prepareIndividualRuntime,executeIndividualRuntime} from "@/src/server/player/IndividualDeletionRuntime";
export const maxDuration=300;
const response=(body:object,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
const valid=(s:unknown):s is string=>typeof s==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(s);
async function executionAvailable(request:NextRequest,mutation=false){
 if(!individualOfficialRequest(request.nextUrl.hostname,request.headers.get("origin"),mutation)||!individualExecutionEnabled())return false;
 try{
  const gate=await adminDb.doc(INDIVIDUAL_LEGACY_GATE).get();
  assertIndividualLegacyGateRetired(gate.data());
  return true;
 }catch{return false;}
}
export async function GET(request:NextRequest){
 try{
   await requireAdminApi(request,true);
   const p=request.nextUrl.searchParams, competitionId=p.get("competitionId"), playerId=p.get("playerId"), mode=p.get("mode");
   if(!valid(competitionId)||!(mode==="legacy-archive"||mode==="archive"||mode==="inspect"&&valid(playerId)))return response({error:"PARAMETRI_NON_VALIDI"},400);
   const competition=await adminDb.collection("competitions").doc(competitionId).get();
   if(!competition.exists)return response({error:"COMPETIZIONE_NON_TROVATA"},404);
   if(mode==="legacy-archive"){
     // Preserve access to immutable historical records, without returning before-images.
     const archives=await adminDb.runTransaction(async tx=>{
       const rows=await tx.get(adminDb.collection("playerCleanupFinalAudits").where("competitionId","==",competitionId).limit(51));
       if(rows.size>50)throw Error("INSPECTION_LIMIT");
       const result=[];
       for(const a of rows.docs){
         const ids:unknown=a.get("playerIds"),changes:unknown=a.get("changes");
         const status=a.get("status");
         if(!Array.isArray(ids)||ids.length<1||ids.length>5||!ids.every(valid)||new Set(ids).size!==ids.length||
            JSON.stringify(ids)!==JSON.stringify([...ids].sort())||!Array.isArray(changes)||changes.length<1||changes.length>45||
            a.get("kind")!=="cleanup-final-v1"||a.get("batchId")!==a.id||a.id!=="batch-"+createHash("sha256").update(JSON.stringify(ids)).digest("hex")||
            !["completed","restored"].includes(status)||!a.createTime)throw Error("ARCHIVE_INVALID");
         const names:string[]=[];
         for(const id of ids){
           const path="players/"+id;
           const indexes=changes.flatMap((c,i)=>c&&c.path===path&&c.removed===true?[i]:[]);
           let name="Nominativo non verificabile";
           if(indexes.length===1){
             const b=await tx.get(a.ref.collection("backups").doc(String(indexes[0])));
             const before=b.get("before");
             if(b.exists&&b.get("path")===path&&b.createTime?.isEqual(a.createTime)&&b.updateTime?.isEqual(a.createTime)&&before?.competitionId===competitionId&&
                typeof before.firstName==="string"&&typeof before.lastName==="string"&&before.firstName.trim()&&before.lastName.trim()&&before.firstName.length<=160&&before.lastName.length<=160)
               name=before.firstName.trim()+" "+before.lastName.trim();
           }
           names.push(name);
         }
         result.push({batchId:a.id,names,status,createdAtMs:a.createTime.toMillis(),documentCount:changes.length});
       }
       return result.sort((a,b)=>b.createdAtMs-a.createdAtMs);
     },{readOnly:true});
     return response({archives,productionWriteAuthorized:false});
   }
   if(mode==="archive"){
     // No backup contents, before-images, private player data or write capabilities are returned.
     const rows=await adminDb.collection("individualPlayerDeletionArchives").where("competitionId","==",competitionId).limit(51).get();
     if(rows.size>50)throw Error("INSPECTION_LIMIT");
     const archives=rows.docs.map(row=>{
       const d=row.data();
       if(d.schema!=="M04E3A-ARCHIVE"||d.archiveId!==row.id||d.competitionId!==competitionId||typeof d.payload!=="string"||Buffer.byteLength(d.payload,"utf8")>400*1024)throw Error("ARCHIVE_INVALID");
       const a=JSON.parse(d.payload) as IndividualDeletionArchiveLocal;
       if(!a||a.id!==row.id||a.checksum!==d.checksum)throw Error("ARCHIVE_INVALID");
       const summary=summarizeIndividualArchiveLocal(a,competitionId);
       if(summary.status!=="ARCHIVE_SUMMARY_LOCAL")throw Error("ARCHIVE_INVALID");
       return summary;
     });
     return response({archives:archives.sort((a,b)=>b.createdAtMs-a.createdAtMs),productionWriteAuthorized:false,executionEnabled:await executionAvailable(request)});
   }
   if(!valid(playerId))return response({error:"GIOCATORE_NON_VALIDO"},400);
   const result=await adminDb.runTransaction(async tx=>{
     const player=await tx.get(adminDb.collection("players").doc(playerId));
     if(!player.exists||player.data()?.competitionId!==competitionId)throw Error("PLAYER_NOT_FOUND");
     const inventory:AuditInventory={players:[{id:player.id,data:player.data()!}]};
     let count=1;
     const read=async(q:Query):Promise<AuditRow[]>=>{
       if(count>=12000)throw Error("INSPECTION_LIMIT");
       const s=await tx.get(q.limit(12001-count));
       count+=s.size;
       if(count>12000)throw Error("INSPECTION_LIMIT");
       return s.docs.map(d=>({id:d.id,data:d.data()}));
     };
     for(const c of INSPECTION_COLLECTIONS){
       if(c==="players")continue;
       const q=adminDb.collection(c);
       if(c==="seasons"||c==="hallOfFame")inventory[c]=await read(q.where("competitionId","==",competitionId));
       else if(c==="seasonPlayers"||c==="finalStagePlayers"||c==="historicalPlayerSeasonStats")inventory[c]=await read(q.where("playerId","==",playerId));
       else inventory[c]=await read(q);
     }
     const seasonIds=new Set(inventory.seasons.map(s=>s.id));
     const checks:TeamCheck[]=[];
     for(const r of [...inventory.seasonPlayers,...inventory.finalStagePlayers]){
       const {seasonId,teamId}=r.data;
       if(!valid(seasonId)||!valid(teamId)||!seasonIds.has(seasonId)||checks.some(c=>c.seasonId===seasonId&&c.teamId===teamId))continue;
       if(count+2>12000)throw Error("INSPECTION_LIMIT");
       count+=2;
       const ref=adminDb.collection("seasons").doc(seasonId);
       const e=await tx.get(ref.collection("teamEntries").doc(teamId));
       const w=await tx.get(ref.collection("withdrawalRegistrations").doc(teamId));
       const team=e.data(), withdrawal=w.data();
       checks.push({seasonId,teamId,active:!!team&&(team.teamId??e.id)===teamId&&team.status==="active"&&(!withdrawal||withdrawal.state!=="active")});
     }
     return buildIndividualInspection(inventory,competitionId,playerId,checks);
   },{readOnly:true});
   return response({...result,executionEnabled:await executionAvailable(request)});
 }catch(e){
   const code=e instanceof Error?e.message:"";
   if(code==="UNAUTHORIZED"||code==="FORBIDDEN")return response({error:code},code==="UNAUTHORIZED"?401:403);
   if(code==="PLAYER_NOT_FOUND")return response({error:"GIOCATORE_NON_TROVATO"},404);
   return response({error:code==="INSPECTION_LIMIT"?"LIMITE_ISPEZIONE":code==="ARCHIVE_INVALID"?"ARCHIVIO_NON_VERIFICABILE":"LETTURA_NON_RIUSCITA"},503);
 }
}
export async function POST(request:NextRequest){
 try{
   const {uid}=await requireAdminApi(request,true);
   if(!await executionAvailable(request,true))return response({error:"ESECUZIONE_NON_ATTIVA"},503);
   const raw=await request.text();
   if(Buffer.byteLength(raw)>16000)return response({error:"PARAMETRI_NON_VALIDI"},400);
   const d=JSON.parse(raw);
   if(!d||typeof d!=="object"||Array.isArray(d))return response({error:"PARAMETRI_NON_VALIDI"},400);
   const keys=Object.keys(d).sort().join(",");
   if(d.kind==="delete"&&keys==="competitionId,kind,mode,playerId"&&valid(d.competitionId)&&valid(d.playerId)&&["season","definitive"].includes(d.mode))
     return response(await prepareIndividualRuntime(uid,{kind:"delete",competitionId:d.competitionId,playerId:d.playerId,mode:d.mode}));
   if(d.kind==="restore"&&keys==="archiveId,competitionId,kind"&&valid(d.competitionId)&&valid(d.archiveId))
     return response(await prepareIndividualRuntime(uid,{kind:"restore",competitionId:d.competitionId,archiveId:d.archiveId}));
   if(d.kind==="execute"&&keys==="confirmation,kind,ticket"&&typeof d.ticket==="string"&&typeof d.confirmation==="string")
     return response(await executeIndividualRuntime(uid,d.ticket,d.confirmation));
   return response({error:"PARAMETRI_NON_VALIDI"},400);
 }catch(e){
   const code=e instanceof Error?e.message:"";
   if(code==="UNAUTHORIZED"||code==="FORBIDDEN")return response({error:code},code==="UNAUTHORIZED"?401:403);
   return response({error:"OPERAZIONE_NON_VERIFICABILE"},503);
 }
}
