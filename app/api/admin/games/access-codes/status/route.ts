import {NextResponse} from "next/server";
// Legacy President Pass endpoint retired. Free codes use the transactional admin endpoint.
export async function POST(){return NextResponse.json({error:"Endpoint non più disponibile."},{status:410,headers:{"Cache-Control":"no-store"}});}
