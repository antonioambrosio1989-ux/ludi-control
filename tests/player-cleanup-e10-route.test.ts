import { test, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";
const mocks=vi.hoisted(()=>({auth:vi.fn(),preview:vi.fn(),competition:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@/src/lib/requireAdminApi",()=>({requireAdminApi:mocks.auth}));
vi.mock("@/src/lib/firebaseAdmin",()=>({adminDb:{collection:()=>({doc:()=>({get:mocks.competition})})}}));
vi.mock("@/src/server/player/PlayerCleanupPreviewServer",()=>({readCleanupSelectionPreview:mocks.preview}));
import {GET} from "../app/api/admin/player-cleanup-preview/route";
function request(query:string){return {nextUrl:new URL("https://example.invalid/api/admin/player-cleanup-preview?"+query)} as unknown as NextRequest;}
beforeEach(()=>{
 vi.resetAllMocks();mocks.auth.mockResolvedValue({uid:"admin"});
 mocks.competition.mockResolvedValue({exists:true});
 mocks.preview.mockResolvedValue({diagnosticOnly:true,deletionAuthorized:false});
});
test("authentication happens before any data access",async()=>{
 mocks.auth.mockRejectedValue(Error("FORBIDDEN"));
 expect((await GET(request("competitionId=league-one&playerId=a"))).status).toBe(403);
 expect(mocks.competition).not.toHaveBeenCalled();expect(mocks.preview).not.toHaveBeenCalled();
});
test("invalid or duplicate selection cannot start inventory",async()=>{
 expect((await GET(request("competitionId=league-one&playerId=a&playerId=a"))).status).toBe(400);
 expect(mocks.preview).not.toHaveBeenCalled();
});
test("valid preview is non-cacheable; no credentials or paths in errors",async()=>{
 const r=await GET(request("competitionId=league-one&playerId=b&playerId=a"));
 expect(r.status).toBe(200);expect(r.headers.get("Cache-Control")).toBe("private, no-store");
 expect(mocks.preview.mock.calls[0][1]).toEqual({competitionId:"league-one",playerIds:["a","b"]});
 mocks.preview.mockRejectedValue(Error("private path"));
 const failed=await GET(request("competitionId=league-one&playerId=a"));
 expect(failed.status).toBe(503);expect(await failed.json()).toEqual({error:"PREVIEW_INCOMPLETE"});
});
