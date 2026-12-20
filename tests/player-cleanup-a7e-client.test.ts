import {test,expect} from "vitest";
import {parseDispatchDetail,parseDispatchList,parseDispatchAccepted} from "../src/services/player/PlayerCleanupAsyncClient";
const jobId="00000000-0000-4000-8000-000000000001",planDigest="a".repeat(64);
const flags={demoOnly:true,productionWriteAuthorized:false};
const request={jobId,phase:"prepare",status:"succeeded",createdAtMs:1000,expiresAtMs:1201000,productionWriteAuthorized:false,result:{status:"awaiting_confirmation",planDigest,changedDocuments:1}};
const job={jobId,action:"archive",planDigest,status:"queued",createdAtMs:1000,expiresAtMs:601000};
const binding={competitionId:"league-one",playerIds:["cleanup-e4-fixture-one"],action:"archive",planDigest};
const executionRequest={jobId,phase:"execute",status:"pending",createdAtMs:1000,expiresAtMs:1201000,productionWriteAuthorized:false};
test("async response checks owner-bound identity, result, phases and flags",()=>{
 const detail={...flags,request,authoritative:{job,binding},executionRequest};
 expect(parseDispatchDetail(detail,jobId,"prepare").executionRequest?.status).toBe("pending");
 expect(()=>parseDispatchDetail({...detail,demoOnly:false},jobId,"prepare")).toThrow();
 expect(()=>parseDispatchDetail({...detail,executionRequest:{...executionRequest,phase:"prepare"}},jobId,"prepare")).toThrow();
 expect(()=>parseDispatchDetail({...detail,authoritative:null},jobId,"prepare")).toThrow();
 expect(()=>parseDispatchDetail({...detail,request:{...request,result:{...request.result,planDigest:"b".repeat(64)}}},jobId,"prepare")).toThrow();
 expect(()=>parseDispatchAccepted({...flags,request},jobId,"execute")).toThrow();
 expect(()=>parseDispatchList({...flags,requests:[request,request],nextCursor:null})).toThrow();
 expect(parseDispatchList({...flags,requests:[request,executionRequest],nextCursor:null}).requests).toHaveLength(2);
});
test("job ledger is authoritative even when transport completion response is lost",()=>{
 const commit={batchId:"batch-"+planDigest,changedDocuments:1,epoch:2};
 const authoritative={job:{...job,status:"committed",commit},binding};
 const running={...executionRequest,status:"running"};
 expect(parseDispatchDetail({...flags,request:running,authoritative},jobId,"execute").authoritative?.job.status).toBe("committed");
 const done={...executionRequest,status:"succeeded",result:{status:"committed",planDigest,changedDocuments:1,epoch:3}};
 expect(()=>parseDispatchDetail({...flags,request:done,authoritative},jobId,"execute")).toThrow();
});
