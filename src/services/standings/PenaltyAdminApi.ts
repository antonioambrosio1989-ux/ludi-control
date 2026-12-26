import {auth} from "@/src/lib/firebase";
import type {PenaltyAdminRequest,PenaltyAdminResult} from "./PenaltyAdminContract";
export async function requestPenaltyAdmin(input:PenaltyAdminRequest):Promise<PenaltyAdminResult>{
 const user=auth.currentUser;
 if(!user)throw Error("Accedi come amministratore.");
 const response=await fetch("/api/admin/standings-penalties",{
  method:"POST",cache:"no-store",headers:{"Content-Type":"application/json",Authorization:"Bearer "+await user.getIdToken()},
  body:JSON.stringify(input),
 });
 const result=await response.json();
 if(!response.ok||result?.ok!==true||result.state?.seasonId!==input.seasonId||result.state?.competitionId!==input.competitionId)
  throw Error(result?.error||"Registro penalizzazioni non disponibile.");
 return result as PenaltyAdminResult;
}
