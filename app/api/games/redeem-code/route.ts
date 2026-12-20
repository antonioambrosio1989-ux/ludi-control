import { assertPlayerWriteUnlocked } from "@/src/server/player/PlayerWriteCoordination";
import { playerWriteMaintenanceResponse } from "@/src/lib/playerWriteMaintenanceResponse";
import { isFreePredictionCarnet, nextFreeCreditBalance, readFreeCredits } from "@/src/server/games/FreePredictionCarnetPolicy";
import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/src/lib/firebaseAdmin";
import { requireGamesApiAccess } from "@/src/lib/requireGamesApiAccess";
import { buildGamesGamePurchaseId, isPurchaseValidForEdition, resolveCurrentGamesSeasonId } from "@/src/server/games/GamesEntitlementServer";
import { validateFreeRedemption } from "@/src/server/games/FreeGameCodePolicy";
export const runtime = "nodejs";
export async function POST(request: Request) {
  const access = await requireGamesApiAccess(request, { rateLimitProfile: "gamesRedeemCode", enforceGameEntitlement: false });
  if (!access.ok) return access.response;
  const body = await request.json().catch(() => null);
  const validId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 200 && !v.includes("/") && v !== "." && v !== "..";
  if (!body || !validId(body.gameId) || !validId(body.gamesSeasonId) || typeof body.code !== "string" || body.code.length > 128) return reply("Richiesta non valida.",400);
  const code = body.code.trim().toUpperCase().replace(/\s+/g, "");
  if (!/^[A-Z0-9-]{8,100}$/.test(code)) return reply("Codice non valido.",400);
  const {gameId, gamesSeasonId} = body as {gameId:string;gamesSeasonId:string};
  const userId = access.decodedToken.uid;
  try {
    if (await resolveCurrentGamesSeasonId() !== gamesSeasonId) return reply("Stagione non attiva.",409);
    const codeRef = adminDb.collection("gamesAccessCodes").doc(createHash("sha256").update(code).digest("hex"));
    const gameRef = adminDb.collection("gamesGames").doc(gameId);
    const seasonRef = adminDb.collection("gamesSeasons").doc(gamesSeasonId);
    const purchaseRef = adminDb.collection("gamesGamePurchases").doc(buildGamesGamePurchaseId({userId,gamesSeasonId,gameId}));
    const error = await adminDb.runTransaction(async tx => {
      await assertPlayerWriteUnlocked(adminDb, tx);
      const [c,g,s,p] = await Promise.all([tx.get(codeRef),tx.get(gameRef),tx.get(seasonRef),tx.get(purchaseRef)]);
      const game = g.data(); const grant = c.data(); const previous = p.data();
      const reason = validateFreeRedemption(grant,game,s.data(),gameId,gamesSeasonId);
      if (reason) return reason;
      if (!game || !grant) return "Codice non valido.";
      const carnet = isFreePredictionCarnet(game);
      const sameEdition = previous && previous.userId === userId && previous.gameId === gameId && previous.gamesSeasonId === gamesSeasonId && isPurchaseValidForEdition(previous,game);
      if (sameEdition && !carnet) return "Gioco già sbloccato.";
      let remainingCredits = 0;
      if (carnet) {
        try { remainingCredits = nextFreeCreditBalance(sameEdition ? readFreeCredits(previous) : 0, grant.carnetCredits); }
        catch { return "Quantità carnet non valida."; }
      }
      tx.update(codeRef,{status:"redeemed",redeemedByUserId:userId,redeemedAt:FieldValue.serverTimestamp(),updatedAt:FieldValue.serverTimestamp()});
      tx.set(purchaseRef,{userId,gameId,gamesSeasonId,status:"active",accessMethod:carnet ? "free_prediction_carnet" : "free_game_code",...(carnet ? {remainingCredits} : {}),accessCodeId:c.id,accessEditionId:game.accessEditionId,accessEndsAt:game.accessEndsAt ?? null,amountTotal:0,currency:"eur",activatedAt:FieldValue.serverTimestamp(),updatedAt:FieldValue.serverTimestamp(),createdAt:previous?.createdAt ?? FieldValue.serverTimestamp()});
      return null;
    });
    if (error) return reply(error,409);
    return NextResponse.json({success:true},{headers:{"Cache-Control":"no-store"}});
  } catch (error) { return playerWriteMaintenanceResponse(error) ?? reply("Riscatto non disponibile.",500); }
}
function reply(error:string,status:number) { return NextResponse.json({error},{status,headers:{"Cache-Control":"no-store"}}); }
