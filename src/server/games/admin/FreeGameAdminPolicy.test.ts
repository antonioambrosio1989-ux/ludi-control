import {describe,it,expect} from "vitest";
import {parseAccessSettings,validId} from "./FreeGameAdminPolicy";
const now=Date.parse("2026-01-01");
const base={priceCents:500,carnetCredits:10,accessEndsAt:"2026-12-01T00:00:00Z"};
describe("free game admin",()=>{
 it("allows a catalog price for ordinary games",()=>expect(parseAccessSettings(base,{slug:"quiz"},now).priceCents).toBe(500));
 it("keeps the actual carnet price zero and saves the indicative catalog price separately",()=>{const settings=parseAccessSettings(base,{slug:"ludi-bet-club"},now);expect(settings).toMatchObject({priceCents:0,carnetCatalogPriceCents:500,carnetCredits:10,freePredictionCarnetEnabled:true});});
 it("rejects invalid indicative carnet prices",()=>{for(const priceCents of [-1,1.5,100001,NaN,"500"])expect(()=>parseAccessSettings({...base,priceCents},{slug:"bet-club"},now)).toThrow();});
 it("rejects invalid quantities and dates",()=>{for(const n of [0,1.5,1001])expect(()=>parseAccessSettings({...base,priceCents:0,carnetCredits:n},{slug:"bet-club"},now)).toThrow();expect(()=>parseAccessSettings({...base,accessEndsAt:"2025-01-01"},{},now)).toThrow();});
 it("rejects invalid IDs",()=>{expect(validId("ludi-bet-club")).toBe(true);expect(validId("../x")).toBe(false);});
});
