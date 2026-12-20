// Browser module replacement only for the isolated Vite test.
declare const __A4B_TOKEN__:string;
export const auth={currentUser:{getIdToken:async()=>__A4B_TOKEN__}};
