import "server-only";
import { FieldValue, type Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/src/lib/firebaseAdmin";
import { buildGamesGamePurchaseId, isPurchaseValidForEdition, resolveCurrentGamesSeasonId } from "@/src/server/games/GamesEntitlementServer";
import { consumeFreeCredit, isFreePredictionCarnet, readFreeCredits } from "./FreePredictionCarnetPolicy";

function refs(gameId: string, uid: string, gamesSeasonId: string) {
  return {game: adminDb.collection("gamesGames").doc(gameId), season: adminDb.collection("gamesSeasons").doc(gamesSeasonId), purchase: adminDb.collection("gamesGamePurchases").doc(buildGamesGamePurchaseId({userId:uid,gameId,gamesSeasonId}))};
}
function balance(game: Record<string,unknown>, purchase: Record<string,unknown> | undefined, gameId:string, uid:string, gamesSeasonId:string) {
  return purchase?.userId === uid && purchase.gameId === gameId && purchase.gamesSeasonId === gamesSeasonId && isPurchaseValidForEdition(purchase,game) ? readFreeCredits(purchase) : 0;
}
export async function getFreePredictionBalance(gameId:string,uid:string) {
  const gamesSeasonId = await resolveCurrentGamesSeasonId();
  if (!gamesSeasonId) throw new Error("CARNET_UNAVAILABLE");
  const r = refs(gameId,uid,gamesSeasonId);
  const [g,s,p] = await Promise.all([r.game.get(),r.season.get(),r.purchase.get()]);
  const game = g.data();
  if (!game || !isFreePredictionCarnet(game) || s.data()?.status !== "active") throw new Error("CARNET_UNAVAILABLE");
  return {gamesSeasonId, remainingCredits:balance(game,p.data(),gameId,uid,gamesSeasonId)};
}
// Caller must finish all transaction reads before invoking this function, and
// must create the submission in this same transaction. Firestore retries both writes together.
export async function consumePredictionCredit(tx:Transaction,gameId:string,uid:string,gamesSeasonId:string) {
  const r = refs(gameId,uid,gamesSeasonId);
  const [g,s,p] = await Promise.all([tx.get(r.game),tx.get(r.season),tx.get(r.purchase)]);
  const game = g.data();
  if (!game || !isFreePredictionCarnet(game) || s.data()?.status !== "active") throw new Error("CARNET_UNAVAILABLE");
  const remainingCredits = consumeFreeCredit(balance(game,p.data(),gameId,uid,gamesSeasonId));
  tx.update(r.purchase,{remainingCredits,updatedAt:FieldValue.serverTimestamp()});
}
