import { createHash, randomBytes, randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { adminDb } from "@/src/lib/firebaseAdmin";
import { requireAdminApi } from "@/src/lib/requireAdminApi";
import { resolveCurrentGamesSeasonId } from "@/src/server/games/GamesEntitlementServer";
import { assertGameWriteUnlocked } from "@/src/server/games/PlayerMergeGameWriteGuard";
import { validateFreeRedemption } from "@/src/server/games/FreeGameCodePolicy";
import { isBetClub, parseAccessSettings, validId } from "@/src/server/games/admin/FreeGameAdminPolicy";
export const runtime = "nodejs";
function reply(body:object,status=200) {return NextResponse.json(body,{status,headers:{"Cache-Control":"no-store"}});}
function failure(error:unknown) {const message=error instanceof Error?error.message:"";return reply({error:message==="UNAUTHORIZED"?"Accesso richiesto.":message==="FORBIDDEN"?"Accesso negato.":message==="CONFIG_INVALID"?"Configurazione non valida.":message==="PLAYER_MERGE_BUSY"?"Operazione non disponibile durante Player Merge.":"Operazione non disponibile."},message==="UNAUTHORIZED"?401:message==="FORBIDDEN"?403:message==="CONFIG_INVALID"?400:message==="PLAYER_MERGE_BUSY"?409:500);}
function iso(value:unknown) {return value instanceof Timestamp?value.toDate().toISOString():typeof value==="string"?value:null;}
export async function GET(request:NextRequest) {
 try {
  await requireAdminApi(request);
  const gameId=request.nextUrl.searchParams.get("gameId");
  if(!validId(gameId))return reply({error:"Gioco non valido."},400);
  const [game,codes]=await Promise.all([adminDb.collection("gamesGames").doc(gameId).get(),adminDb.collection("gamesAccessCodes").where("gameId","==",gameId).limit(200).get()]);
  const g=game.data();if(!g)return reply({error:"Gioco non trovato."},404);
  return reply({game:{priceCents:isBetClub(g)?(g.carnetCatalogPriceCents??0):(g.priceCents??0),accessEditionId:g.accessEditionId??null,accessEndsAt:iso(g.accessEndsAt),carnetCredits:g.carnetCredits??10,isCarnet:isBetClub(g)},codes:codes.docs.filter(d=>d.data().type==="free_game").map(d=>{const c=d.data();return {id:d.id,status:c.status,accessEditionId:c.accessEditionId,gamesSeasonId:c.gamesSeasonId,carnetCredits:c.carnetCredits??null,redeemedByUserId:c.redeemedByUserId??null,createdAt:iso(c.createdAt),redeemedAt:iso(c.redeemedAt)};}),limited:codes.size===200});
 }catch(error){return failure(error);}
}
export async function POST(request:NextRequest) {
 try {
  const {uid}=await requireAdminApi(request);
  const body=await request.json().catch(()=>null);
  if(!body||!validId(body.gameId)||!validId(body.gamesSeasonId)||!["configure","generate","revoke"].includes(body.action))return reply({error:"Richiesta non valida."},400);
  const {gameId,gamesSeasonId}=body;
  if(await resolveCurrentGamesSeasonId()!==gamesSeasonId)return reply({error:"Stagione non attiva."},409);
  const gameRef=adminDb.collection("gamesGames").doc(gameId),seasonRef=adminDb.collection("gamesSeasons").doc(gamesSeasonId);
  const plainCode="LUDI-"+randomBytes(16).toString("hex").toUpperCase();
  const codeId=createHash("sha256").update(plainCode).digest("hex");
  if(body.action==="revoke"&&(!validId(body.codeId)||! /^[a-f0-9]{64}$/.test(body.codeId)))return reply({error:"Codice non valido."},400);
  const ref=adminDb.collection("gamesAccessCodes").doc(body.action==="revoke"?body.codeId:codeId);
  const result=await adminDb.runTransaction(async tx=>{
   await assertGameWriteUnlocked(adminDb,tx);
   const [gs,ss,cs]=await Promise.all([tx.get(gameRef),tx.get(seasonRef),tx.get(ref)]);
   const game=gs.data(),season=ss.data();
   if(!game||season?.status!=="active")return {error:"Gioco o stagione non disponibili."};
   if(body.action==="configure") {
    const settings=parseAccessSettings(body,game);
    if(body.expectedEditionId!==(game.accessEditionId??null))return {error:"Edizione cambiata: ricarica la configurazione."};
    const edition=body.newEdition===true||!game.accessEditionId?randomUUID():game.accessEditionId;
    tx.update(gameRef,{...settings,accessEndsAt:Timestamp.fromDate(settings.accessEndsAt),accessEditionId:edition,updatedAt:FieldValue.serverTimestamp()});return {success:true};
   }
   if(body.action==="revoke") {
    const c=cs.data();if(!c||c.type!=="free_game"||c.gameId!==gameId||c.gamesSeasonId!==gamesSeasonId||c.status!=="available")return {error:"Codice non revocabile."};
    tx.update(ref,{status:"disabled",revokedBy:uid,updatedAt:FieldValue.serverTimestamp()});return {success:true};
   }
   if(body.expectedEditionId!==game.accessEditionId)return {error:"Edizione cambiata: ricarica la configurazione."};
   const grant={type:"free_game",status:"available",gameId,gamesSeasonId,accessEditionId:game.accessEditionId, ...(isBetClub(game)?{carnetCredits:game.carnetCredits}:{}),amountTotal:0,issuedBy:uid,redeemedByUserId:null,redeemedAt:null};
   const reason=validateFreeRedemption(grant,game,season,gameId,gamesSeasonId);if(reason)return {error:reason};
   tx.create(ref,{...grant,createdAt:FieldValue.serverTimestamp(),updatedAt:FieldValue.serverTimestamp()});return {success:true,code:plainCode};
  });
  return reply(result,"error" in result?409:200);
 }catch(error){return failure(error);}
}
