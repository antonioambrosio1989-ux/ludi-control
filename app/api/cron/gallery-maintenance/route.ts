import "server-only";
import { playerWriteMaintenanceResponse } from "@/src/lib/playerWriteMaintenanceResponse";
import { timingSafeEqual } from "node:crypto";
import { NextRequest } from "next/server";
import { runMaintenance } from "@/src/lib/gallery/maintenanceExecutor";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=60;
const reply=(data:object,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
export async function GET(request:NextRequest){
 const secret=process.env.CRON_SECRET;
 if(!secret)return reply({error:"Unauthorized"},401);
 const a=Buffer.from(request.headers.get("authorization")??""),b=Buffer.from(`Bearer ${secret}`);
 if(a.length!==b.length||!timingSafeEqual(a,b))return reply({error:"Unauthorized"},401);
 try{return reply(await runMaintenance());}catch(error){return playerWriteMaintenanceResponse(error) ?? reply({error:"Maintenance interrupted"},500);}
}
