/** Only called with a server-generated plan. No retry after dispatch. */
type Obj=Record<string,unknown>;
type Method="beginTransaction"|"batchGet"|"commit"|"rollback";
export type AtomicTransport=(method:Method,body:Obj)=>Promise<unknown>;
type Dependency={name:string;updateTime:string};
const plain=(x:unknown):x is Obj=>!!x&&typeof x==="object"&&!Array.isArray(x);
export async function dispatchIndividualAtomicCommit(post:AtomicTransport,writes:readonly Obj[],dependencies:readonly Dependency[],canDispatch:()=>boolean=()=>true){
 let transaction:string|undefined,dispatched=false;
 try{
  if(dependencies.length!==3||new Set(dependencies.map(d=>d.name)).size!==3||!writes.length||writes.length>400)throw Error("F9_REQUEST");
  const started=await post("beginTransaction",{options:{readWrite:{}}});
  if(!plain(started)||typeof started.transaction!=="string"||!started.transaction)throw Error("F9_TRANSACTION");
  transaction=started.transaction;
  const rows=await post("batchGet",{documents:dependencies.map(d=>d.name),transaction});
  if(!Array.isArray(rows)||rows.length!==dependencies.length)throw Error("F9_DEPENDENCIES");
  const names=new Set<string>();
  for(const row of rows){
   const f=row?.found;
   if(!plain(f)||typeof f.name!=="string"||names.has(f.name)||!dependencies.some(d=>d.name===f.name&&d.updateTime===f.updateTime))throw Error("F9_STALE");
   names.add(f.name);
  }
  if(!canDispatch())throw Error("F9_EXPIRED");
  dispatched=true;
  const result=await post("commit",{transaction,writes});
  if(!plain(result)||typeof result.commitTime!=="string"||!Array.isArray(result.writeResults)||result.writeResults.length!==writes.length)throw Error("F9_COMMIT_RESPONSE");
  return "COMMITTED" as const;
 }catch{
  if(dispatched)return "UNKNOWN" as const;
  if(transaction){try{await post("rollback",{transaction});}catch{return "UNKNOWN" as const;}}
  return "REJECTED_BEFORE_COMMIT" as const;
 }
}
