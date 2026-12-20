import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { initializeApp, deleteApp, type App } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { createOperationalTask, mutateOperationalTask } from "../src/server/operations/OperationalTaskServer";
import { operationsError } from "../src/server/operations/OperationsHttp";
import { PLAYER_WRITE_MUTEX } from "../src/server/player/PlayerWriteCoordination";

let app: App;
let db: Firestore;
vi.mock("server-only",()=>({}));
vi.mock("@/src/lib/firebaseAdmin",()=>({get adminDb(){return db;}}));
beforeAll(async()=>{
  if(process.env.GCLOUD_PROJECT!=="demo-ludi-player-merge-v3" ||
     process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:8188" ||
     process.env.FIREBASE_AUTH_EMULATOR_HOST!=="127.0.0.1:9198" ||
     process.env.NODE_ENV!=="test") throw Error("A2B3A DEMO ONLY");
  app=initializeApp({projectId:"demo-ludi-player-merge-v3"},"cleanup-a2b3a");
  db=getFirestore(app,"default");
  expect(await db.listCollections()).toHaveLength(0);
});
afterAll(async()=>{if(db)await db.terminate();if(app)await deleteApp(app);});
test("operational task and reminder writes are atomic and blocked by maintenance",async()=>{
  const uid="demo-admin";
  const taskInput={title:"Demo reminder",notes:"",category:"sport",priority:"high",
    repeat:"weekly",competitionId:null,dueAtMs:Date.now()+7200000,pushEnabled:true,reminderMinutes:[0,60]};
  const task=await createOperationalTask(uid,taskInput);
  const ref=db.doc("adminOperationalTasks/"+task.id);
  const before=await ref.get();
  const lock=db.doc(PLAYER_WRITE_MUTEX);
  await lock.create({token:"demo"});
  try {
    await expect(createOperationalTask(uid,taskInput)).rejects.toThrow("PLAYER_MERGE_BUSY");
    for(const action of ["complete","archive","update"])
      await expect(mutateOperationalTask(uid,{id:task.id,revision:1,action,task:taskInput})).rejects.toThrow("PLAYER_MERGE_BUSY");
    expect((await ref.get()).updateTime?.isEqual(before.updateTime!)).toBe(true);
    expect((await db.collection("adminOperationalTasks").get()).size).toBe(1);
    expect((await db.collection("adminOperationalReminders").get()).size).toBe(2);
    const response=operationsError(new Error("PLAYER_MERGE_BUSY"));
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("30");
    expect((await response.json()).code).toBe("PLAYER_MERGE_BUSY");
  } finally {await lock.delete();}
  const completed=await mutateOperationalTask(uid,{id:task.id,revision:1,action:"complete"});
  expect(completed.nextId).toBeTruthy();
  expect((await ref.get()).get("status")).toBe("done");
  expect((await db.collection("adminOperationalTasks").get()).size).toBe(2);
  expect((await db.collection("adminOperationalReminders").get()).size).toBe(4);
});
