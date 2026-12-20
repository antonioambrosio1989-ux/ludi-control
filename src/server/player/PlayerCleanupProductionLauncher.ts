import "server-only";
import type {NextRequest} from "next/server";
const project="ludi-os",number="677217641135",region="europe-west8";
const job="ludi-cleanup-autonomous-prod",account="ludi-cleanup-invoke-prod@ludi-os.iam.gserviceaccount.com";
const subject="owner:ludi-team:project:ludi-control:environment:production";
const aud="//iam.googleapis.com/projects/"+number+"/locations/global/workloadIdentityPools/ludi-cleanup-prod/providers/vercel";
function claims(req:NextRequest){
 const env=process.env;
 if(env.VERCEL!=="1"||env.VERCEL_ENV!=="production"||env.NODE_ENV!=="production"||
  !env.VERCEL_URL||req.nextUrl.hostname!=="control.ludisleague.it"||
  !/^ludi-control-[a-z0-9]+-ludi-team\.vercel\.app$/.test(env.VERCEL_URL)||
  env.FIRESTORE_EMULATOR_HOST||env.FIREBASE_AUTH_EMULATOR_HOST)throw Error("NOT_FOUND");
 const token=req.headers.get("x-vercel-oidc-token");
 if(!token||token.length>16000||!/^[-\w]+\.[-\w]+\.[-\w]+$/.test(token))throw Error("OIDC_UNAVAILABLE");
 const c=JSON.parse(Buffer.from(token.split(".")[1],"base64url").toString("utf8"));
 // This parse is only a sanity check; Google STS verifies signature, issuer, audience and CEL.
 if(c.iss!=="https://oidc.vercel.com/ludi-team"||c.aud!=="https://vercel.com/ludi-team"||
  c.sub!==subject||c.environment!=="production"||
  c.owner_id!=="team_tRSD9uJTv6fgLenq1V0JNiWa"||c.project_id!=="prj_q1QKSwMDEyzwKoDys0P7Gch3s7Mh"||
  !/^dpl_[A-Za-z0-9]+$/.test(c.deployment_id)||
  !Number.isSafeInteger(c.exp)||c.exp<=Date.now()/1000)throw Error("OIDC_IDENTITY_MISMATCH");
 return {token,identity:{issuer:c.iss,audience:c.aud,subject:c.sub,ownerId:c.owner_id,projectId:c.project_id,deploymentId:c.deployment_id,environment:c.environment}};
}
async function json(url:string,init:RequestInit){
 const r=await fetch(url,{...init,cache:"no-store",redirect:"error",signal:AbortSignal.timeout(12000)});
 if(!r.ok)throw Error("CLOUD_PROBE_DENIED");
 return await r.json();
}
async function exchange(token:string){
 const sts=await json("https://sts.googleapis.com/v1/token",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({
  grant_type:"urn:ietf:params:oauth:grant-type:token-exchange",
  requested_token_type:"urn:ietf:params:oauth:token-type:access_token",
  subject_token_type:"urn:ietf:params:oauth:token-type:jwt",audience:aud,
  scope:"https://www.googleapis.com/auth/cloud-platform",subject_token:token})});
 if(typeof sts.access_token!=="string")throw Error("CLOUD_PROBE_DENIED");
 const access=await json("https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/"+account+":generateAccessToken",{
  method:"POST",headers:{Authorization:"Bearer "+sts.access_token,"Content-Type":"application/json"},
  body:JSON.stringify({scope:["https://www.googleapis.com/auth/cloud-platform"],lifetime:"600s"})});
 if(typeof access.accessToken!=="string")throw Error("CLOUD_PROBE_DENIED");
 return access.accessToken as string;
}
const runBase="https://run.googleapis.com/v2/projects/"+project+"/locations/"+region+"/jobs/";
async function permissions(access:string,name:string){
 const r=await fetch(runBase.replace("/v2/","/v1/")+name+":testIamPermissions",{method:"POST",headers:{Authorization:"Bearer "+access,"Content-Type":"application/json"},
  body:JSON.stringify({permissions:["run.jobs.run","run.jobs.runWithOverrides","run.jobs.update","run.jobs.delete"]}),cache:"no-store",redirect:"error",signal:AbortSignal.timeout(12000)});
 if(r.status===403)return [];
 if(!r.ok)throw Error("CLOUD_PROBE_DENIED");
 const x=await r.json();return Array.isArray(x.permissions)?x.permissions:[];
}
export async function fixedProductionLauncher(req:NextRequest){
 const {token}=claims(req);
 if(req.headers.get("origin")!=="https://control.ludisleague.it")throw Error("API_INVALID_REQUEST");
 const access=await exchange(token);
 const [allowed,other]=await Promise.all([permissions(access,job),permissions(access,"ludi-cleanup-autonomous-a10")]);
 if(allowed.length!==1||allowed[0]!=="run.jobs.run"||other.length!==0)throw Error("CLOUD_PROBE_DENIED");
 const check=await fetch("https://firestore.googleapis.com/v1/projects/ludi-os/databases/default/documents/playerCleanupPublicEpoch/global",{
  headers:{Authorization:"Bearer "+access},cache:"no-store",redirect:"error",signal:AbortSignal.timeout(12000)});
 if(check.status!==403)throw Error("CLOUD_PROBE_DENIED");
 return async()=>{
  const op=await json(runBase+job+":run",{method:"POST",headers:{Authorization:"Bearer "+access,"Content-Type":"application/json"},body:"{}"});
  if(typeof op.name!=="string"||!/^projects\/(ludi-os|677217641135)\/locations\/europe-west8\/operations\/[A-Za-z0-9_-]+$/.test(op.name))throw Error("CLOUD_PROBE_DENIED");
  const m=typeof op.metadata?.name==="string"?/^projects\/(ludi-os|677217641135)\/locations\/europe-west8\/jobs\/ludi-cleanup-autonomous-prod\/executions\/(ludi-cleanup-autonomous-prod-[a-z0-9]{5,32})$/.exec(op.metadata.name):null;
  if(!m)throw Error("CLOUD_PROBE_DENIED");
  return m[2];
 };
}
