import { describe,it,expect } from "vitest";
import { validateFreeRedemption } from "./FreeGameCodePolicy";
const code={type:"free_game",status:"available",gameId:"g",gamesSeasonId:"s",accessEditionId:"e"};
const game={status:"active",accessEditionId:"e"};
const season={status:"active"};
const check=(c:Record<string,unknown>=code,g:Record<string,unknown>=game,s:Record<string,unknown>=season)=>validateFreeRedemption(c,g,s,"g","s",1000);
describe("free game redemption",()=>{
 it("accepts matching code",()=>expect(check()).toBeNull());
 it("rejects legacy, used and wrong game codes",()=>{for(const c of [{...code,type:"president"},{...code,status:"redeemed"},{...code,gameId:"other"},{...code,gamesSeasonId:"other"}])expect(check(c)).not.toBeNull();});
 it("rejects wrong edition and expired code",()=>{expect(check({...code,accessEditionId:"old"})).not.toBeNull();expect(check({...code,expiresAt:1000})).not.toBeNull();});
 it("rejects inactive games and seasons",()=>{expect(check(code,{...game,status:"suppressed"})).not.toBeNull();expect(check(code,game,{status:"closed"})).not.toBeNull();});
 it("blocks carnets until supported",()=>expect(check(code,{...game,slug:"ludi-bet-club"})).not.toBeNull());
});
