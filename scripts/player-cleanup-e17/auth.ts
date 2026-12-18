// Replaces the Firebase browser module ONLY in the isolated Vite test.
declare const __E17_TOKEN__: string;
export const auth={currentUser:{getIdToken:async()=>__E17_TOKEN__}};
