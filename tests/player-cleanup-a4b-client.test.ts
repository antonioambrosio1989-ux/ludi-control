import {test,expect} from "vitest";
import {parseCleanupJobDetail,parseCleanupJobList,parseCleanupJobMutation,parseCleanupPrepared} from "../src/services/player/PlayerCleanupAutonomousClient";
const jobId="00000000-0000-4000-8000-000000000001",planDigest="a".repeat(64),playerIds=["cleanup-e4-fixture-one"],competitionId="league-one";
const flags={demoOnly:true,productionWriteAuthorized:false};
const j={jobId,action:"archive",planDigest,status:"awaiting_confirmation",createdAtMs:1000,expiresAtMs:601000};
const binding={competitionId,playerIds,action:"archive",planDigest};
const detail={...flags,job:j,binding};
const expected={jobId,action:"archive" as const,competitionId,playerIds};
const plan={...binding,digest:planDigest,diagnosticOnly:true,productionWriteAuthorized:false,changedDocuments:1};
test("requires explicit demo markers, exact identity and synthetic selection",()=>{
 expect(parseCleanupJobDetail(detail,jobId).binding).toEqual(binding);
 expect(()=>parseCleanupJobDetail({...detail,demoOnly:false},jobId)).toThrow();
 expect(()=>parseCleanupJobDetail({...detail,binding:{...binding,playerIds:["real-player"]}},jobId)).toThrow();
 expect(()=>parseCleanupJobDetail(detail,"00000000-0000-4000-8000-000000000002")).toThrow();
 expect(()=>parseCleanupJobDetail({...detail,binding:{...binding,planDigest:"b".repeat(64)}},jobId)).toThrow();
});
test("rejects mismatched prepared plans, invalid states, fake commits and duplicate page rows",()=>{
 const r=parseCleanupPrepared({...flags,job:j,plan},expected);
 expect(r.changedDocuments).toBe(1);
 expect(()=>parseCleanupPrepared({...flags,job:j,plan:{...plan,playerIds:["cleanup-e4-fixture-two"]}},expected)).toThrow();
 expect(()=>parseCleanupJobMutation({...flags,job:{...j,status:"committed"}},r,["committed"])).toThrow();
 expect(()=>parseCleanupJobMutation({...flags,job:{...j,status:"cancelled"}},r,["queued"])).toThrow();
 expect(parseCleanupJobMutation({...flags,job:{...j,status:"queued"}},r,["queued"]).job.status).toBe("queued");
 expect(()=>parseCleanupJobList({...flags,jobs:[j,j],nextCursor:null})).toThrow();
 expect(parseCleanupJobList({...flags,jobs:[j],nextCursor:null}).jobs).toHaveLength(1);
});
