"use client";
import { auth } from "@/src/lib/firebase";

export type ManualMergeInput = {
  targetPlayerId: string;
  sourcePlayerId: string;
  currentSeasonId?: string;
};
export type ManualMergeResult = {
  targetPlayerId: string;
  sourcePlayerId: string;
  targetPlayerName: string;
  sourcePlayerName: string;
  documentsAffected: number;
  sourceRosters: number;
  historicalStats: number;
  otherReferences: number;
  userPreferences: number;
  planDigest: string;
  applyAllowed: boolean;
  completed?: boolean;
  auditId?: string;
};
async function call(action: "preview" | "apply", input: ManualMergeInput, planDigest?: string) {
  const user=auth.currentUser;
  if(!user) throw new Error("Sessione scaduta: accedi nuovamente.");
  const token=await user.getIdToken();
  const response=await fetch("/api/admin/player-merge",{
    method:"POST", headers:{"Content-Type":"application/json","Authorization":`Bearer ${token}`},
    body:JSON.stringify({action,targetPlayerId:input.targetPlayerId,sourcePlayerId:input.sourcePlayerId,planDigest}),
    cache:"no-store",
  });
  const result=await response.json() as ManualMergeResult & {error?:string};
  if(!response.ok) throw new Error(result.error || "Unione non riuscita.");
  return result;
}
export async function previewPlayersAdminApi(input: ManualMergeInput): Promise<ManualMergeResult> {
  return call("preview",input);
}
export async function mergePlayersAdminApi(input: ManualMergeInput, planDigest: string): Promise<ManualMergeResult> {
  return call("apply",input,planDigest);
}
