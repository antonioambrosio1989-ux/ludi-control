import { beforeAll, afterAll, test, expect } from "vitest";
import { initializeApp, deleteApp, type App } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { canApplyMergeInDemo, DEMO_PROJECT } from "../src/services/player/playerMergeSafety";
import { archivePlayerInDemo, restorePlayerInDemo } from "../src/server/player/PlayerCleanupArchiveDemo";
import { parseTemporaryLineupGuestId } from "../src/services/match/TemporaryMatchPlayer";
let app:App,db:Firestore;
beforeAll(async()=>{
  if(process.env.GCLOUD_PROJECT!==DEMO_PROJECT||!canApplyMergeInDemo(process.env,DEMO_PROJECT)||
    process.env.LUDI_PLAYER_CLEANUP_E4_DEMO!=="true"||!/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST??""))throw Error("E4 EMULATORE DEMO OBBLIGATORIO");
  app=initializeApp({projectId:DEMO_PROJECT},"cleanup-e4-demo");
  db=getFirestore(app,"default");
  expect(Reflect.get(db,"projectId")).toBe(DEMO_PROJECT);
  expect(await db.listCollections()).toHaveLength(0);
},120000);
afterAll(async()=>{if(db)await db.terminate();if(app)await deleteApp(app);});
const marker={syntheticCleanupFixture:true};
async function seed(tag:string) {
  const pid="cleanup-e4-fixture-"+tag,season="e4-season-"+tag,mid="e4-match-"+tag,roster="e4-roster-"+tag;
  const key="sp_"+Buffer.from(JSON.stringify([season,pid])).toString("base64url");
  const report={matchId:mid,status:"played",homeScore:1,awayScore:0,homePresentPlayerIds:[pid],awayPresentPlayerIds:[],
    performances:{[pid]:{playerId:pid,teamId:"home",status:"rated",vote:7,goals:1,assists:0,yellowCards:0,redCards:0}},
    goals:[{id:"g",teamId:"home",scorerPlayerId:pid,minute:2,type:"action"}]};
  const originals:Record<string,Record<string,unknown>>={
    ["players/"+pid]:{...marker,firstName:"Mario",lastName:"Rossi",competitionId:"league-one"},
    ["playerPrivateProfiles/"+pid]:{...marker,birthYear:1992},
    ["seasons/"+season]:{...marker,status:"active",competitionId:"league-one",name:"2026/27"},
    ["seasonPlayers/"+roster]:{...marker,playerId:pid,seasonId:season,teamId:"home",role:"Attaccante",status:"inactive"},
    ["seasonPlayerKeys/"+key]:{...marker,playerId:pid,seasonId:season,seasonPlayerId:roster},
    ["matches/"+mid]:{...marker,seasonId:season,status:"played",homeTeamId:"home",awayTeamId:"away",homeScore:1,awayScore:0},
    ["matchReports/"+mid]:{...marker,matchId:mid,seasonId:season,status:"published",version:1,data:report},
    ["matchReports/"+mid+"/versions/1"]:{...marker,matchId:mid,seasonId:season,version:1,data:report},
  };
  const batch=db.batch();for(const [path,data] of Object.entries(originals))batch.create(db.doc(path),data);await batch.commit();
  return {pid,mid,roster,key,originals,audit:"playerCleanupE4DemoAudits/"+pid};
}
test("archivia profilo sintetico, mantiene risultato e nome, ripristina tutto in modo atomico",async()=>{
  const x=await seed("roundtrip");
  const result=await archivePlayerInDemo(db,"league-one",x.pid);
  expect(result).toMatchObject({demoOnly:true,appearanceCount:1,convertedReports:1,changedDocuments:6});
  expect((await db.doc("players/"+x.pid).get()).exists).toBe(false);
  expect((await db.doc("playerPrivateProfiles/"+x.pid).get()).exists).toBe(false);
  expect((await db.doc("seasonPlayers/"+x.roster).get()).exists).toBe(false);
  expect((await db.doc("seasonPlayerKeys/"+x.key).get()).exists).toBe(false);
  const current=(await db.doc("matchReports/"+x.mid).get()).data()!,temp=current.data.homePresentPlayerIds[0];
  expect(parseTemporaryLineupGuestId(temp)?.name).toBe("Mario Rossi");
  expect(current.data.homeScore).toBe(1);expect(current.data.goals[0].scorerPlayerId).toBe(temp);
  expect((await db.doc("matchReports/"+x.mid+"/versions/1").get()).get("data")).toEqual(current.data);
  expect((await db.doc("matches/"+x.mid).get()).data()).toEqual(x.originals["matches/"+x.mid]);
  expect((await db.doc(x.audit).collection("backups").get()).size).toBe(6);
  await restorePlayerInDemo(db,x.pid);
  for(const [path,data] of Object.entries(x.originals))expect((await db.doc(path).get()).data()).toEqual(data);
  expect((await db.doc("playerMergeTombstones/"+x.pid).get()).exists).toBe(false);
  expect((await db.doc(x.audit).get()).get("status")).toBe("restored");
  expect((await db.doc("playerMergeLocks/global").get()).exists).toBe(false);
},120000);
test("riferimento sconosciuto impedisce qualsiasi cancellazione e backup",async()=>{
  const x=await seed("unknown");await db.doc("unknownRoot/parent/nested/ref").create({playerId:x.pid});
  await expect(archivePlayerInDemo(db,"league-one",x.pid)).rejects.toThrow("E4_UNSUPPORTED_REFERENCE");
  expect((await db.doc("players/"+x.pid).get()).exists).toBe(true);
  expect((await db.doc(x.audit).get()).exists).toBe(false);
  expect((await db.doc("matchReports/"+x.mid).get()).data()).toEqual(x.originals["matchReports/"+x.mid]);
  expect((await db.doc("playerMergeLocks/global").get()).exists).toBe(false);
},120000);
test("ricontrolla rosa attiva prima di scrivere",async()=>{
  const x=await seed("active");await db.doc("seasonPlayers/"+x.roster).update({status:"active"});
  await expect(archivePlayerInDemo(db,"league-one",x.pid)).rejects.toThrow("E4_NOT_ELIGIBLE");
  expect((await db.doc(x.audit).get()).exists).toBe(false);
  expect((await db.doc("players/"+x.pid).get()).exists).toBe(true);
},120000);
test("rifiuta ripristino se il tabellino è stato modificato anche a parità di nome",async()=>{
  const x=await seed("restore-conflict");await archivePlayerInDemo(db,"league-one",x.pid);
  await db.doc("matchReports/"+x.mid).update({note:"modifica successiva"});
  await expect(restorePlayerInDemo(db,x.pid)).rejects.toThrow("E4_RESTORE_CONFLICT");
  expect((await db.doc("players/"+x.pid).get()).exists).toBe(false);
  expect((await db.doc(x.audit).get()).get("status")).toBe("completed");
},120000);
test("nessun accesso per identità non sintetiche o flag disarmato",async()=>{
  await expect(archivePlayerInDemo(db,"league-one","real-player")).rejects.toThrow("E4_DEMO_ONLY");
  const prev=process.env.LUDI_PLAYER_CLEANUP_E4_DEMO;delete process.env.LUDI_PLAYER_CLEANUP_E4_DEMO;
  try{await expect(archivePlayerInDemo(db,"league-one","cleanup-e4-fixture-disabled")).rejects.toThrow("E4_DEMO_ONLY");}
  finally{process.env.LUDI_PLAYER_CLEANUP_E4_DEMO=prev;}
});
