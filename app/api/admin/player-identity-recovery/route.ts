import "server-only";
import type { NextRequest } from "next/server";
import { adminDb } from "@/src/lib/firebaseAdmin";
import { requireAdminApi } from "@/src/lib/requireAdminApi";
import { recoveryFingerprint } from "@/src/services/match/MatchIdentityRecovery";
import { executeMatchIdentityRecovery, type ApprovedRecoveryItem } from "@/src/server/player/MatchIdentityRecoveryTransaction";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=120;
const reply=(body:object,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
const APPROVED_DIGEST="fa892ed104e258d4a0ca6d02db83d26ef19586f1d0283d291e93c328e6348884";
export async function POST(request:NextRequest){
  // Inactive on all preview deployments and by default on production.
  if(process.env.VERCEL!=="1"||process.env.NODE_ENV!=="production"||process.env.VERCEL_ENV!=="production"||process.env.LUDI_M06_IDENTITY_RECOVERY!=="final3-v1"||
     process.env.CLOUD_RUN_JOB||process.env.FIRESTORE_EMULATOR_HOST||process.env.FIREBASE_AUTH_EMULATOR_HOST||process.env.FIREBASE_ADMIN_PROJECT_ID!=="ludi-os"||
     Reflect.get(adminDb,"projectId")!=="ludi-os"||Reflect.get(adminDb,"databaseId")!=="default"||
     request.nextUrl.hostname!=="control.ludisleague.it"||request.headers.get("origin")!=="https://control.ludisleague.it")return reply({error:"NOT_FOUND"},404);
  try{
    const {uid}=await requireAdminApi(request,true);
    if(Number(request.headers.get("content-length")??0)>32768)return reply({error:"INVALID_PLAN"},400);
    const raw=await request.text();
    if(Buffer.byteLength(raw)>32768)return reply({error:"INVALID_PLAN"},400);
    const input=JSON.parse(raw);
    if(!input||!Array.isArray(input.items)||!["preview","commit"].includes(input.action)||
      (input.action==="commit"&&input.confirmation!=="RECUPERA M06")||recoveryFingerprint(input.items)!==APPROVED_DIGEST)
      return reply({error:"INVALID_PLAN"},400);
    return reply(await executeMatchIdentityRecovery(adminDb,input.items as ApprovedRecoveryItem[],uid,input.action,APPROVED_DIGEST));
  }catch(error){
    const code=error instanceof Error?error.message:"";
    if(code==="UNAUTHORIZED"||code==="FORBIDDEN"||code==="ADMIN_REVOKED")return reply({error:"ACCESS_DENIED"},403);
    return reply({error:"RECOVERY_REQUIRES_REVIEW",checkStatus:true},409);
  }
}
