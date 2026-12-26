import type {PenaltyCommand,PenaltyRegistry} from "./StandingsPenaltyRegistry";
import {parsePenaltyCommand} from "./StandingsPenaltyRegistry";
import type {PenaltyEvaluation} from "./StandingsPenalties";
export type PenaltyAdminRequest=
 | {action:"inspect";seasonId:string;competitionId:string}
 | {action:"preview";seasonId:string;competitionId:string;command:PenaltyCommand}
 | {action:"commit";seasonId:string;competitionId:string;command:PenaltyCommand;token:string;approval:string};
export type PenaltyAdminState={
 seasonId:string;competitionId:string;registry:PenaltyRegistry;
 teams:{teamId:string;name:string;active:boolean}[];
 deductions:{teamId:string;points:number}[];evaluations:PenaltyEvaluation[];
 writable:boolean;
};
export type PenaltyAdminPreview={state:PenaltyAdminState;next:PenaltyRegistry;
 deductions:{teamId:string;points:number}[];evaluations:PenaltyEvaluation[];changed:boolean;token:string};
export type PenaltyAdminResult={ok:true;state:PenaltyAdminState;preview?:PenaltyAdminPreview};
const isId=(v:unknown):v is string=>typeof v==="string"&&/^[\w-]{1,128}$/.test(v);
export function parsePenaltyAdminRequest(raw:unknown):PenaltyAdminRequest{
 if(!raw||typeof raw!=="object"||Array.isArray(raw))throw Error("Richiesta non valida.");
 const v=raw as Record<string,unknown>;
 if(!isId(v.seasonId)||!isId(v.competitionId))throw Error("Stagione o competizione non valida.");
 const base={seasonId:v.seasonId,competitionId:v.competitionId};
 const keys=(list:string[])=>Object.keys(v).sort().join("|")===list.sort().join("|");
 if(v.action==="inspect"&&keys(["action","seasonId","competitionId"]))return {...base,action:"inspect"};
 if(v.action==="preview"&&keys(["action","seasonId","competitionId","command"]))return {...base,action:"preview",command:parsePenaltyCommand(v.command)};
 if(v.action==="commit"&&keys(["action","seasonId","competitionId","command","token","approval"])&&
  typeof v.token==="string"&&/^[a-f0-9]{64}$/.test(v.token)&&typeof v.approval==="string"){
  const command=parsePenaltyCommand(v.command);
  if(v.approval!==(command.kind==="automatic"?"CONFERMA REGOLA":"CONFERMA"))throw Error("Conferma non valida.");
  return {...base,action:"commit",command,token:v.token,approval:v.approval};
 }
 throw Error("Richiesta non valida.");
}
