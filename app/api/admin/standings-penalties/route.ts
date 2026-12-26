import "server-only";
import type {NextRequest} from "next/server";
import {adminDb} from "@/src/lib/firebaseAdmin";
import {requireAdminApi} from "@/src/lib/requireAdminApi";
import {playerWriteMaintenanceResponse} from "@/src/lib/playerWriteMaintenanceResponse";
import {parsePenaltyAdminRequest} from "@/src/services/standings/PenaltyAdminContract";
import {individualOfficialRequest} from "@/src/server/player/IndividualDeletionOfficialRequest";
import {executePenaltyAdmin} from "@/src/server/standings/PenaltyAdminService";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const reply=(body:object,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
const messages:Record<string,string>={
 FORBIDDEN:"Accesso amministratore richiesto.",
 SEASON_NOT_FOUND:"Stagione non trovata.",
 SCOPE_MISMATCH:"Competizione e stagione non corrispondono.",
 SEASON_CLOSED:"Stagione non attiva o regular season chiusa.",
 SPORTING_BUSY:"Operazione sportiva in corso. Riprova dopo la conclusione.",
 PREVIEW_STALE:"Calendario, tabellini o registro cambiati: genera una nuova anteprima.",
 PENALTY_WRITES_DISABLED:"Salvataggio disabilitato fino al completamento del collaudo federato.",
};
export async function POST(request:NextRequest){
 let uid:string;
 try{({uid}=await requireAdminApi(request,true));}catch{return reply({error:messages.FORBIDDEN},403);}
 let input;
 try{
  if(Number(request.headers.get("content-length")??0)>8192)return reply({error:"Richiesta troppo grande."},413);
  const body=await request.text();
  if(Buffer.byteLength(body,"utf8")>8192)return reply({error:"Richiesta troppo grande."},413);
  input=parsePenaltyAdminRequest(JSON.parse(body));
 }catch{return reply({error:"Richiesta o conferma non valida."},400);}
 if(process.env.VERCEL_ENV==="production"&&input.action==="commit"&&!individualOfficialRequest(request.nextUrl.hostname,request.headers.get("origin"),true))
  return reply({error:"Salvataggio disponibile solo dal dominio ufficiale."},409);
 try{return reply(await executePenaltyAdmin(adminDb,uid,input));}
 catch(error){
  const busy=playerWriteMaintenanceResponse(error);if(busy)return busy;
  const code=error instanceof Error?error.message:"";
  if(Object.hasOwn(messages,code))return reply({error:messages[code]},code==="FORBIDDEN"?403:409);
  // Controlled validation failures can be reviewed in the server logs.
  console.error("Penalty registry operation refused",error);
  return reply({error:"Verifica non superata. Controlla il regolamento, i dati sportivi e la revisione del registro; aggiorna prima di riprovare."},409);
 }
}
