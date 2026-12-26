import test from "node:test";
import assert from "node:assert/strict";
import {individualOfficialRequest as allowed} from "../src/server/player/IndividualDeletionOfficialRequest.ts";
test("M04/M03: dominio ufficiale e Origin esatti, candidato escluso",()=>{
 assert.equal(allowed("control.ludisleague.it",null,false),true);
 assert.equal(allowed("control.ludisleague.it","https://control.ludisleague.it",true),true);
 for(const host of ["ludi-control-candidate-ludi-team.vercel.app","localhost","control.ludisleague.it.invalid","CONTROL.LUDISLEAGUE.IT"])assert.equal(allowed(host,"https://control.ludisleague.it",true),false);
 for(const origin of [null,"null","http://control.ludisleague.it","https://control.ludisleague.it.invalid","https://ludisleague.it"])assert.equal(allowed("control.ludisleague.it",origin,true),false);
});
