import test from "node:test";
import assert from "node:assert/strict";
import { celebrationRatio, readCelebrationImages } from "../src/services/home/CelebrationImages.ts";
import { amendedMonthlyWindow, mergePublishedMonthlyCandidates } from "../src/services/games/voting/PublishedMonthlyEdit.ts";
import { buildXiAttendanceKey, buildXiAttendance, meetsBuildXiAttendance } from "../src/services/games/voting/BuildXiExportEligibility.ts";
test("N01 three ratios, invalid formats",()=>{
 assert.equal(celebrationRatio(1080,1080),"1:1");
 assert.equal(celebrationRatio(1080,1350),"4:5");
 assert.equal(celebrationRatio(1080,1920),"9:16");
 assert.equal(celebrationRatio(1920,1080),null);
 assert.equal(celebrationRatio(0,0),null);
});
test("N01 read allowed images only, dedup and bound",()=>{
 const valid={id:"a",url:"https://firebasestorage.googleapis.com/v0/b/x/o/y",ratio:"4:5"};
 assert.deepEqual(readCelebrationImages([valid,valid,{...valid,id:"b",url:"https://other.invalid"}]),[valid]);
 assert.equal(readCelebrationImages(Array.from({length:10},(_,i)=>({...valid,id:String(i)}))).length,8);
});
const candidate={id:"p1",label:"Player",playerId:"p1",teamId:"t1",imageUrl:"https://a.example/one"};
test("N05/N07 replace/remove cover, preserve immutable identity",()=>{
 const media={...candidate, imageUrl:"https://a.example/two",coverUrl:"https://a.example/cover"};
 const next=mergePublishedMonthlyCandidates([candidate],[media],"imageUrl");
 assert.deepEqual(next,[media]);
 assert.deepEqual(mergePublishedMonthlyCandidates(next,[candidate],"imageUrl"),[candidate]);
 assert.equal(candidate.imageUrl,"https://a.example/one");
});
test("N07 cannot change identity, order, count, remove primary or use insecure URL",()=>{
 for(const bad of [{...candidate,id:"p2"},{...candidate,label:"Other"},{...candidate,teamId:"t2"},{...candidate,imageUrl:""},{...candidate,imageUrl:"http://a.example/x"}]){
  assert.throws(()=>mergePublishedMonthlyCandidates([candidate],[bad],"imageUrl"));
 }
 assert.throws(()=>mergePublishedMonthlyCandidates([candidate],[],"imageUrl"));
});
test("N08 move opening forward, preserve existing unchanged seconds, reject ended windows",()=>{
 const open=1000, close=open+259200000, now=2000;
 assert.deepEqual(amendedMonthlyWindow(open,close,open,now),{opensAtMs:open,closesAtMs:close});
 assert.deepEqual(amendedMonthlyWindow(open,close,5000,now),{opensAtMs:5000,closesAtMs:259205000});
 assert.throws(()=>amendedMonthlyWindow(open,close,5000,close));
});
test("N11 60 percent inclusive, dedup and own team counts",()=>{
 const fixtures=Array.from({length:5},(_,i)=>({id:String(i),homeTeamId:"a",awayTeamId:"b"}));
 const reports=fixtures.map((m,i)=>({matchId:m.id,data:{homePresentPlayerIds:i<3?["p","p"]:[],awayPresentPlayerIds:["q"]}}));
 const a=buildXiAttendance(fixtures,[...reports,reports[0],{matchId:"unpublished",data:{homePresentPlayerIds:["p"]}}]);
 assert.equal(a.available.get("a"),5);
 assert.equal(a.appearances.get(buildXiAttendanceKey("a","p")),3);
 assert.equal(a.appearances.get(buildXiAttendanceKey("b","p")),undefined);
 assert.ok(meetsBuildXiAttendance(3,5));
 assert.ok(!meetsBuildXiAttendance(2,5));
 assert.ok(!meetsBuildXiAttendance(0,0));
 assert.ok(!meetsBuildXiAttendance(6,5));
});
