import "server-only";
import type { NextRequest } from "next/server";
import { requireAdminApi } from "@/src/lib/requireAdminApi";
import { adminDb } from "@/src/lib/firebaseAdmin";
import { parseCleanupPreviewSelection } from "@/src/services/player/PlayerCleanupPreviewModel";
import { readCleanupSelectionPreview } from "@/src/server/player/PlayerCleanupPreviewServer";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=120;
const response=(body:object,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
/** GET only: no lock acquisition, backups, writes, deletion or execution token. */
export async function GET(request:NextRequest){
 try{
   await requireAdminApi(request,true);
   const params=request.nextUrl.searchParams;
   if(params.getAll("competitionId").length!==1)return response({error:"PREVIEW_INVALID_SELECTION"},400);
   const selection=parseCleanupPreviewSelection(params.get("competitionId"),params.getAll("playerId"));
   if(!(await adminDb.collection("competitions").doc(selection.competitionId).get()).exists)return response({error:"COMPETITION_NOT_FOUND"},404);
   return response(await readCleanupSelectionPreview(adminDb,selection));
 }catch(error){
   const code=error instanceof Error?error.message:"";
   if(code==="UNAUTHORIZED"||code==="FORBIDDEN")return response({error:code},code==="UNAUTHORIZED"?401:403);
   if(code==="PREVIEW_INVALID_SELECTION")return response({error:code},400);
   return response({error:"PREVIEW_INCOMPLETE"},503);
 }
}
