import {describe,it,expect} from "vitest";
import {isFreePredictionCarnet,readFreeCredits,nextFreeCreditBalance,consumeFreeCredit} from "./FreePredictionCarnetPolicy";
const game={accessMode:"carnet",freePredictionCarnetEnabled:true,priceCents:0,status:"active",accessEditionId:"e"};
describe("free prediction credits",()=>{
 it("requires explicit free active configuration",()=>{expect(isFreePredictionCarnet(game)).toBe(true);for(const g of [{...game,priceCents:1},{...game,freePredictionCarnetEnabled:false},{...game,status:"waiting"},{...game,accessEditionId:""}])expect(isFreePredictionCarnet(g)).toBe(false);});
 it("ignores indicative catalog price but rejects a real charge",()=>{expect(isFreePredictionCarnet({...game,carnetCatalogPriceCents:500})).toBe(true);expect(isFreePredictionCarnet({...game,carnetCatalogPriceCents:500,priceCents:500})).toBe(false);});
 it("rejects paid and legacy balances",()=>{expect(readFreeCredits({accessMethod:"stripe",amountTotal:0,remainingCredits:10})).toBe(0);expect(readFreeCredits({accessMethod:"free_prediction_carnet",amountTotal:100,remainingCredits:10})).toBe(0);});
 it("reads only valid integer balances",()=>{const p={accessMethod:"free_prediction_carnet",amountTotal:0};expect(readFreeCredits({...p,remainingCredits:10})).toBe(10);for(const n of [-1,1.5,NaN,1001,"10"])expect(readFreeCredits({...p,remainingCredits:n})).toBe(0);});
 it("adds frozen code quantities",()=>{expect(nextFreeCreditBalance(3,10)).toBe(13);expect(nextFreeCreditBalance(0,5)).toBe(5);for(const n of [0,-1,1.5,1001,"10"])expect(()=>nextFreeCreditBalance(0,n)).toThrow("CARNET_INVALID");});
 it("consumes exactly one and rejects empty balances",()=>{expect(consumeFreeCredit(10)).toBe(9);expect(consumeFreeCredit(1)).toBe(0);expect(()=>consumeFreeCredit(0)).toThrow("NO_PREDICTION_CREDITS");});
});
