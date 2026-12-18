import { beforeAll, afterAll, test, expect } from "vitest";
import { initializeApp, deleteApp, type App } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { applyMatchDisplayInversion } from "../src/server/calendar/MatchDisplayInversion";
import { runCalendarRoutineOnAuthorizedDb } from "../src/server/calendar/CalendarRoutineOperationsLoader";
import { applyCalendarToAuthorizedDb } from "../src/server/calendar/CalendarReorganizationApplyLoader";
import { calendarApplyEmulatorEnabled } from "../src/server/calendar/CalendarReorganizationApplyGate";

const project="demo-ludi-calendar-e9";
let app:App,db:Firestore;
const command={matchId:"e9-match",seasonId:"e9-season",homeTeamId:"home",awayTeamId:"away",expectedInverted:false,inverted:true};
const match={seasonId:"e9-season",homeTeamId:"home",awayTeamId:"away",status:"played",homeScore:2,awayScore:1,syntheticCleanupFixture:true};
const routine={kind:"publish" as const,seasonId:"e9-season",matchweek:1,baseline:'["calendar-routine-v1",[]]'};
const apply={validation:{seasonId:"e9-season",targetMatchweek:1,includeIncompleteWeeks:false,baseline:'["calendar-v1",[]]',
 plan:{moves:[{matchId:"e9-match",toMatchweek:2}],fixtures:[],replacedMatchIds:[]}},reviewedSporting:'{"version":"sporting-v1","protectedThrough":0}'};
beforeAll(async()=>{
 if(process.env.LUDI_E9_ISOLATED!=="1"||process.env.GCLOUD_PROJECT!==project||process.env.FIREBASE_ADMIN_PROJECT_ID!==project||!calendarApplyEmulatorEnabled(process.env))throw Error("E9 DEMO ONLY");
 app=initializeApp({projectId:project},"calendar-e9-demo");
 db=getFirestore(app,"default");
 expect(Reflect.get(db,"projectId")).toBe(project);
 expect(await db.listCollections()).toHaveLength(0);
 await db.doc("seasons/e9-season").create({status:"active",syntheticCleanupFixture:true});
 await db.doc("matches/e9-match").create(match);
 await db.doc("admins/e9-admin").create({active:true,syntheticCleanupFixture:true});
},120000);
afterAll(async()=>{if(db)await db.terminate();if(app)await deleteApp(app);});
test("all three calendar mutations fail with player lock and leave documents unchanged",async()=>{
 await db.doc("playerMergeLocks/global").create({token:"e9-test",action:"delete-demo",syntheticCleanupFixture:true});
 try {
  await expect(applyMatchDisplayInversion(db,command,()=>true)).rejects.toThrow("PLAYER_MERGE_BUSY");
  await expect(runCalendarRoutineOnAuthorizedDb(db,"e9-admin",routine)).rejects.toThrow("PLAYER_MERGE_BUSY");
  await expect(applyCalendarToAuthorizedDb(db,"e9-admin",apply)).rejects.toThrow("PLAYER_MERGE_BUSY");
  expect((await db.doc("matches/e9-match").get()).data()).toEqual(match);
  expect((await db.listCollections()).map(c=>c.id).sort()).toEqual(["admins","matches","playerMergeLocks","seasons"]);
 }finally{await db.doc("playerMergeLocks/global").delete();}
 await applyMatchDisplayInversion(db,command,()=>true);
 expect((await db.doc("matches/e9-match").get()).data()).toEqual({...match,displayInverted:true});
},120000);
