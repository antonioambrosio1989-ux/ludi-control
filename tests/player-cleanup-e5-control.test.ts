import { test } from "vitest";
import assert from "node:assert/strict";
import { isArchivedMatchPlayerId, createTemporaryLineupGuestId } from "../src/services/match/TemporaryMatchPlayer";
import { MatchweekAwardsEngine } from "../src/application/matchweek-awards/MatchweekAwardsEngine";
import { MatchweekDataBuilder } from "../src/application/matchweek-data/MatchweekDataBuilder";
const archived=createTemporaryLineupGuestId({teamId:"h",guestId:"archived-"+"a".repeat(64),name:"Mario Rossi",role:"Attaccante"});
const guest=createTemporaryLineupGuestId({teamId:"h",guestId:"ordinary",name:"Bianchi Luca",role:"Difensore"});
const regular="regular";
const make=(playerId:string,goals:number,role:"Difensore"|"Attaccante"="Attaccante")=>({playerId,playerName:playerId,teamId:"h",teamName:"Home",role,appearances:1,goals,assists:goals,mvp:1,cleanSheets:0,voteTotal:9,voteCount:1});
test("solo il nonce E4 è archiviato",()=>{assert.equal(isArchivedMatchPlayerId(archived),true);assert.equal(isArchivedMatchPlayerId(guest),false);});
test("candidati manuali Top Five e MVP escludono archivio, non ospiti normali",()=>{const r=MatchweekAwardsEngine.manualTopFive({players:[make(archived,5),make(guest,2,"Difensore"),make(regular,1)]});assert.ok(!JSON.stringify(r).includes(archived));assert.ok(r.all.some(e=>e.playerId===guest));});
test("premi automatici non considerano archiviato",()=>{const r=MatchweekAwardsEngine.generate({players:[make(archived,8),make(regular,1)]});assert.equal(r.topScorer?.playerId,regular);assert.ok(!JSON.stringify(r).includes(archived));});
test("builder matchweek esclude archivio, conserva ospiti normali",()=>{
 const data={status:"played",homeScore:1,awayScore:0,homePresentPlayerIds:[archived,guest],awayPresentPlayerIds:[],performances:{[archived]:{playerId:archived,teamId:"h",status:"rated",vote:9},[guest]:{playerId:guest,teamId:"h",status:"rated",vote:7}},goals:[{scorerPlayerId:archived,teamId:"h",type:"action"}]};
 const r=MatchweekDataBuilder.build({matchweek:1,matches:[{id:"m",matchweek:1,status:"played",homeTeamId:"h",awayTeamId:"a"}],reports:[{matchId:"m",status:"published",data}],teams:[{id:"h",name:"Home"}],players:[],seasonPlayers:[]} as unknown as Parameters<typeof MatchweekDataBuilder.build>[0]);
 assert.deepEqual(r.players.map(e=>e.playerId),[guest]);
});
