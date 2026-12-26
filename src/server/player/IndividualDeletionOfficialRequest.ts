/** Candidate deployments never execute M04 or M03 writes. Origin is an extra
 * browser check, not an authentication mechanism. Other routes still require
 * their own authorization; this helper does not establish writer coverage. */
export function individualOfficialRequest(host:string,origin:string|null,mutation:boolean){
 return host==="control.ludisleague.it"&&(!mutation||origin==="https://control.ludisleague.it");
}
