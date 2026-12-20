import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { initializeApp, deleteApp, type App } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import Stripe from "stripe";
import { createHash } from "node:crypto";
import { PLAYER_WRITE_MUTEX, PLAYER_WRITE_LEASES } from "../src/server/player/PlayerWriteCoordination";
import { activatePaidEntitlement, recordPaymentLifecycle } from "../src/server/payments/StripePaymentLifecycleServer";
import { POST as redeem } from "../app/api/games/redeem-code/route";
import { POST as checkout } from "../app/api/games/checkout/route";

let db: Firestore;
let app: App;
let webhook: typeof import("../app/api/stripe/webhook/route").POST;
const secret = "whsec_a2b2_synthetic_local_only";
const localStripe = new Stripe("sk_test_a2b2_synthetic_local_only");
vi.mock("server-only",()=>({}));
vi.mock("@/src/lib/firebaseAdmin",()=>({get adminDb(){return db;}}));
// Use the real Stripe signature verifier, with a synthetic secret and no remote API calls.
vi.mock("@/src/lib/stripe",async()=>{
  const {default: StripeSDK}=await import("stripe");
  return {stripe:new StripeSDK("sk_test_a2b2_synthetic_local_only"),stripeLiveMode:false};
});
vi.mock("@/src/lib/requireGamesApiAccess",()=>({requireGamesApiAccess:async()=>({ok:true,decodedToken:{uid:"a2b2"}})}));

beforeAll(async()=>{
  if(process.env.GCLOUD_PROJECT!=="demo-ludi-player-merge-v3" ||
     process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:8188" ||
     process.env.FIREBASE_AUTH_EMULATOR_HOST!=="127.0.0.1:9198" ||
     process.env.NODE_ENV!=="test") throw Error("A2B2 DEMO ONLY");
  app=initializeApp({projectId:"demo-ludi-player-merge-v3"},"cleanup-a2b2");
  db=getFirestore(app,"default");
  expect(await db.listCollections()).toHaveLength(0);
  vi.stubEnv("STRIPE_WEBHOOK_SECRET",secret);
  webhook=(await import("../app/api/stripe/webhook/route")).POST;
  await db.doc("gamesSeasons/a2b2-season").create({status:"active",isCurrent:true});
});
afterAll(async()=>{vi.unstubAllEnvs();if(db)await db.terminate();if(app)await deleteApp(app);});

function signed(id:string,type:string,object:Record<string,unknown>,valid=true){
  const payload=JSON.stringify({id,object:"event",type,data:{object},livemode:false,created:Math.floor(Date.now()/1000)});
  const signature=localStripe.webhooks.generateTestHeaderString({payload,secret:valid?secret:"whsec_wrong"});
  return new Request("http://localhost/api/stripe/webhook",{method:"POST",body:payload,headers:{"stripe-signature":signature}});
}
const paid={id:"cs_a2b2",payment_status:"paid",payment_intent:"pi_a2b2",amount_total:100,currency:"eur",
  metadata:{purchaseType:"games_pass",gamesSeasonId:"a2b2-season",userId:"a2b2",checkoutAttemptId:"attempt-a2b2"}};
const subscription="gamesSubscriptions/a2b2-a2b2-season";
const checkoutLock="gamesCheckoutLocks/a2b2-a2b2-season";
const eventRef=(id:string)=>db.doc("stripeWebhookEvents/"+id);
const lock=()=>db.doc(PLAYER_WRITE_MUTEX);

test("checkout stays disabled and invalid signatures are rejected without writes",async()=>{
  const res=await checkout(new Request("http://localhost/api/games/checkout",{method:"POST"}));
  expect(res.status).toBe(503); expect((await res.json()).code).toBe("GAMES_CHECKOUT_DISABLED");
  const invalid=await webhook(signed("evt_invalid","checkout.session.completed",paid,false));
  expect(invalid.status).toBe(400);
  expect((await db.collection("stripeWebhookEvents").get()).empty).toBe(true);
  expect((await db.collection(PLAYER_WRITE_LEASES).get()).empty).toBe(true);
});

test("signed delivery is not acknowledged or saved while maintenance owns mutex",async()=>{
  await db.doc(checkoutLock).create({attemptId:"attempt-a2b2"});
  await lock().create({token:"a2b2",action:"archive"});
  try {
    const response=await webhook(signed("evt_paid","checkout.session.completed",paid));
    expect(response.status).toBe(503);expect((await response.json()).code).toBe("PLAYER_MERGE_BUSY");
    await expect(activatePaidEntitlement(db.doc(subscription),{paymentIntentId:"pi_a2b2",createdAt:1})).rejects.toThrow("PLAYER_MERGE_BUSY");
    await expect(recordPaymentLifecycle({paymentIntentId:"pi_a2b2",signal:{type:"refund",full:true},eventId:"evt_refund"})).rejects.toThrow("PLAYER_MERGE_BUSY");
    expect((await db.doc(checkoutLock).get()).get("attemptId")).toBe("attempt-a2b2");
    for (const name of ["stripeWebhookEvents","stripePaymentLifecycle","gamesSubscriptions","gamesGamePurchases",PLAYER_WRITE_LEASES]) expect((await db.collection(name).get()).empty).toBe(true);
  } finally {await lock().delete();}
});

test("redelivery after unlock activates only once; concurrent duplicates stay idempotent",async()=>{
  const deliver=()=>webhook(signed("evt_paid","checkout.session.completed",paid));
  const results=await Promise.all([deliver(),deliver()]);
  expect(results.some(r=>r.status===200)).toBe(true);
  expect(results.every(r=>r.status===200||r.status===500)).toBe(true);
  const event=await eventRef("evt_paid").get();
  expect(event.get("status")).toBe("processed");expect(event.get("attempts")).toBe(1);
  const before=await db.doc(subscription).get();expect(before.get("status")).toBe("active");
  expect((await db.doc(checkoutLock).get()).exists).toBe(false);
  const again=await deliver();expect(again.status).toBe(200);expect((await again.json()).duplicate).toBe(true);
  expect((await db.doc(subscription).get()).updateTime?.isEqual(before.updateTime!)).toBe(true);
  expect((await db.collection(PLAYER_WRITE_LEASES).get()).empty).toBe(true);
});

test("refund is deferred and then applied; delayed checkout cannot reactivate it",async()=>{
  await lock().create({token:"a2b2",action:"archive"});
  const refund={id:"ch_a2b2",payment_intent:"pi_a2b2",amount:100,amount_refunded:100,refunded:true};
  const deliver=()=>webhook(signed("evt_refund","charge.refunded",refund));
  try {
    expect((await deliver()).status).toBe(503);
    expect((await eventRef("evt_refund").get()).exists).toBe(false);
    expect((await db.doc(subscription).get()).get("status")).toBe("active");
  } finally {await lock().delete();}
  expect((await deliver()).status).toBe(200);
  expect((await db.doc(subscription).get()).get("status")).toBe("revoked");
  expect((await webhook(signed("evt_paid_late","checkout.session.async_payment_succeeded",paid))).status).toBe(200);
  expect((await db.doc(subscription).get()).get("status")).toBe("revoked");
  expect((await db.collection(PLAYER_WRITE_LEASES).get()).empty).toBe(true);
});

test("failed event remains retryable; no success or dangling lease on validation failure",async()=>{
  const bad={...paid,metadata:{purchaseType:"games_pass"}};
  const deliver=()=>webhook(signed("evt_bad","checkout.session.completed",bad));
  expect((await deliver()).status).toBe(500);
  expect((await eventRef("evt_bad").get()).get("status")).toBe("failed");
  expect((await deliver()).status).toBe(500);
  expect((await eventRef("evt_bad").get()).get("attempts")).toBe(2);
  expect((await db.collection(PLAYER_WRITE_LEASES).get()).empty).toBe(true);
});

test("redeem-code write transaction is locked even if request passed the rate limit earlier",async()=>{
  const code="LUDI-A2B2-CODE";
  const codeRef=db.doc("gamesAccessCodes/"+createHash("sha256").update(code).digest("hex"));
  await db.doc("gamesGames/demo").create({status:"active",accessEditionId:"edition-a2b2"});
  await codeRef.create({type:"free_game",status:"available",gameId:"demo",gamesSeasonId:"a2b2-season",accessEditionId:"edition-a2b2"});
  const request=()=>new Request("http://localhost/api/games/redeem-code",{method:"POST",body:JSON.stringify({gameId:"demo",gamesSeasonId:"a2b2-season",code})});
  await lock().create({token:"a2b2",action:"archive"});
  try {
    const res=await redeem(request());
    expect(res.status).toBe(503);expect((await res.json()).code).toBe("PLAYER_MERGE_BUSY");
    expect((await codeRef.get()).get("status")).toBe("available");
    expect((await db.collection("gamesGamePurchases").get()).empty).toBe(true);
  } finally {await lock().delete();}
  expect((await redeem(request())).status).toBe(200);
  expect((await codeRef.get()).get("status")).toBe("redeemed");
  expect((await db.collection("gamesGamePurchases").get()).size).toBe(1);
  expect((await redeem(request())).status).toBe(409);
});
