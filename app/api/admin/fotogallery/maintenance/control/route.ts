import "server-only";
import { playerWriteMaintenanceResponse } from "@/src/lib/playerWriteMaintenanceResponse";
import { NextRequest } from "next/server";
import { requireAdminApi } from "@/src/lib/requireAdminApi";
import { maintenanceArmed, maintenanceStatus, runMaintenance, setMaintenanceEnabled } from "@/src/lib/gallery/maintenanceExecutor";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=60;
const reply=(data:object,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
export async function GET(request:NextRequest){
 try{await requireAdminApi(request);}catch{return reply({error:"Accesso amministratore richiesto."},403);}
 try{return reply(await maintenanceStatus());}catch{return reply({error:"Impossibile leggere la manutenzione."},500);}
}
export async function POST(request:NextRequest){
 let uid:string;
 try{({uid}=await requireAdminApi(request));}catch{return reply({error:"Accesso amministratore richiesto."},403);}
 try{
  const {action,confirm}=await request.json();
  if(!["enable","disable","run"].includes(action))return reply({error:"Azione non valida."},400);
  if(!maintenanceArmed()||(action!=="disable"&&confirm!==true))return reply({error:"Manutenzione non autorizzata in questo ambiente."},409);
  if(action==="run")return reply(await runMaintenance());
  await setMaintenanceEnabled(action==="enable",uid);
  return reply(await maintenanceStatus());
 }catch(error){return playerWriteMaintenanceResponse(error) ?? reply({error:"Operazione di manutenzione non completata. Consultare il registro."},500);}
}
