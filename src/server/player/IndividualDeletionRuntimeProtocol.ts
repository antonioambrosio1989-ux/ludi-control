import {createHmac,timingSafeEqual} from "node:crypto";
import type {prepareIndividualAtomicDeletionLocal,prepareIndividualAtomicRestoreLocal} from "../../services/player/IndividualDeletionAtomicPlan";
export type RuntimeTicket=Extract<ReturnType<typeof prepareIndividualAtomicDeletionLocal>|ReturnType<typeof prepareIndividualAtomicRestoreLocal>,{ticket:unknown}>["ticket"];
const purpose="ludi-individual-final9";
const validSecret=(s:string)=>/^[a-fA-F0-9]{64}$/.test(s);
function mac(payload:string,secret:string){return createHmac("sha256",Buffer.from(secret,"hex")).update(purpose+"."+payload).digest();}
export function signIndividualTicket(t:RuntimeTicket,secret:string){
 if(!validSecret(secret))throw Error("F9_SECRET");
 const payload=Buffer.from(JSON.stringify(t)).toString("base64url");
 if(payload.length>12000)throw Error("F9_TICKET");
 return payload+"."+mac(payload,secret).toString("hex");
}
export function readIndividualTicket(value:unknown,actor:string,word:unknown,now:number,secret:string):RuntimeTicket{
 if(!validSecret(secret)||typeof value!=="string"||value.length>12100||!/^[A-Za-z0-9_-]+\.[a-f0-9]{64}$/.test(value))throw Error("F9_CONFIRMATION");
 const [payload,signature]=value.split(".");
 if(!timingSafeEqual(mac(payload,secret),Buffer.from(signature,"hex")))throw Error("F9_CONFIRMATION");
 const t=JSON.parse(Buffer.from(payload,"base64url").toString("utf8")) as RuntimeTicket;
 if(t.schema!=="M04E3A"||!["delete","restore"].includes(t.kind)||t.intent.actorId!==actor||
    !Number.isSafeInteger(now)||now<t.intent.createdAtMs||now>=t.intent.expiresAtMs||
    t.intent.expiresAtMs-t.intent.createdAtMs!==600000||word!==(t.kind==="delete"?"ELIMINA":"RIPRISTINA"))throw Error("F9_CONFIRMATION");
 return t;
}
