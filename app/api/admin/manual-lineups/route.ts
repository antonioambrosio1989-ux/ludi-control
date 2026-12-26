import { NextRequest, NextResponse } from "next/server";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const headers={"Cache-Control":"no-store","Referrer-Policy":"no-referrer"};
const fail=(error:string,status:number)=>NextResponse.json({error},{status,headers});
export async function POST(request:NextRequest){
  if(process.env.VERCEL_ENV!=="production"||request.headers.get("host")!=="control.ludisleague.it")return fail("Disponibile dopo il rilascio ufficiale.",503);
  const authorization=request.headers.get("authorization");
  if(!authorization?.match(/^Bearer \S+$/i))return fail("Autenticazione richiesta.",401);
  if(request.headers.get("origin")!=="https://control.ludisleague.it"||!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")||Number(request.headers.get("content-length")??0)>8192)return fail("Richiesta non valida.",400);
  try{
    const body=await request.text();
    if(Buffer.byteLength(body)>8192)return fail("Richiesta non valida.",400);
    const upstream=await fetch("https://europe-west1-ludi-os.cloudfunctions.net/adminManualLineups",{method:"POST",headers:{authorization,"Content-Type":"application/json"},body,cache:"no-store",redirect:"error",signal:AbortSignal.timeout(55000)});
    if(![200,400,401,403,409,503].includes(upstream.status))return fail("Servizio non disponibile.",503);
    return NextResponse.json(await upstream.json(),{status:upstream.status,headers});
  }catch{return fail("Servizio non disponibile.",503);}
}
