import test,{after} from "node:test";
import assert from "node:assert/strict";
import {registerHooks} from "node:module";
registerHooks({resolve(s,c,n){if((c.parentURL?.endsWith("IndividualDeletionInventoryReader.ts")||c.parentURL?.endsWith("IndividualDeletionEmulatorGrpcReader.ts")||c.parentURL?.endsWith("IndividualDeletionFirestoreCodec.ts"))&&s.startsWith(".")&&!s.endsWith(".ts"))return n(s+".ts",c);return n(s,c);}});
const {M04E2B2_PROJECT:project}=await import("../src/services/player/IndividualDeletionEmulatorRestReader.ts");
const {createIndividualEmulatorGrpcReader:create}=await import("../src/services/player/IndividualDeletionEmulatorGrpcReader.ts");
const {readIndividualFirestoreInventory:read}=await import("../src/services/player/IndividualDeletionInventoryReader.ts");
// Construct adapter BEFORE any fixture writes: its environment checks must pass.
const c=create(1);
after(()=>c.close());
if(process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:18780")throw Error("Isolamento emulator M04E2B2 non confermato.");
const base="http://127.0.0.1:18780/v1/projects/"+project+"/databases/(default)/documents";
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function seed(path,fields){
 if(!/^[a-zA-Z0-9]+(?:\/[a-zA-Z0-9]+)+$/.test(path)||path.split("/").length%2!==0)throw Error("Fixture path non valida");
 if(process.env.LUDI_M04E2B2_ISOLATED!=="1"||process.env.GCLOUD_PROJECT!==project||process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:18780")throw Error("Isolamento perso");
 const r=await fetch(base+"/"+path,{method:"PATCH",redirect:"error",headers:{Authorization:"Bearer owner","Content-Type":"application/json"},body:JSON.stringify({fields}),signal:AbortSignal.timeout(15000)});
 assert.equal(r.ok,true,"Scrittura fixture demo fallita HTTP "+r.status);
 return r.json();
}
function value(r,p){return r.documents.find(d=>d.path===p)?.data;}
function complete(r){assert.equal(r.status,"INVENTORY_LOCAL_COMPLETE",r.reason);assert.equal(r.productionWriteAuthorized,false);}
test("snapshot emulator reale, pagine, figli orfani, tipi nativi e mutazioni successive",async()=>{
 const initial=await read(c.scope,await c.acquireSnapshot(),c.transport);complete(initial);assert.equal(initial.documents.length,0);
 await seed("players/p1",{name:{stringValue:"Before"},large:{integerValue:"9007199254740993"}});
 await seed("players/p2",{name:{stringValue:"Other"}});
 await seed("players/p1/versions/v1",{snapshot:{stringValue:"original"}});
 await seed("missing/ghost/children/sub",{opaque:{bytesValue:"YQ=="},timestamp:{timestampValue:"2026-01-02T03:04:05.123456Z"}});
 await sleep(100);
 const t=await c.acquireSnapshot();
 const before=await read(c.scope,t,c.transport);complete(before);
 assert.deepEqual(before.documents.map(d=>d.path),["missing/ghost/children/sub","players/p1","players/p1/versions/v1","players/p2"]);
 assert.deepEqual(before.missingAncestors,["missing/ghost"]);
 assert.deepEqual(before.opaquePaths,["missing/ghost/children/sub"]);
 assert.equal(value(before,"players/p1").large.value,"9007199254740993");
 assert.equal(value(before,"missing/ghost/children/sub").timestamp.value,"2026-01-02T03:04:05.123456000Z");
 // New top-level and nested collections plus a changed document: older
 // snapshot must neither discover them nor read their newer contents.
 await sleep(100);
 await seed("players/p1",{name:{stringValue:"After"}});
 await seed("newCollection/n1",{name:{stringValue:"New"}});
 await seed("players/p2/newNested/n2",{name:{stringValue:"New child"}});
 const old=await read(c.scope,t,c.transport);complete(old);
 assert.equal(old.inventoryFingerprint,before.inventoryFingerprint,"L'emulatore non conserva lo snapshot richiesto");
 assert.equal(value(old,"players/p1").name,"Before");
 assert.ok(!old.collections.includes("newCollection")&&!old.collections.includes("players/p2/newNested"));
 await sleep(100);
 const fresh=await read(c.scope,await c.acquireSnapshot(),c.transport);complete(fresh);
 assert.equal(value(fresh,"players/p1").name,"After");
 assert.equal(fresh.documents.length,6);
 assert.notEqual(fresh.inventoryFingerprint,before.inventoryFingerprint);
 assert.ok(fresh.collections.includes("newCollection")&&fresh.collections.includes("players/p2/newNested"));
 console.log("M04E2B2 - SNAPSHOT EMULATORE VERIFICATO - SOLO FIXTURE DEMO");
});
