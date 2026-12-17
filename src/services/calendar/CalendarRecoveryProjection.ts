/** Read-only design for completing an incomplete single round robin without rewriting
 * historical sporting membership. No Firestore writes, no authorization to apply.
 * Consumers must explicitly support recovery fixtures before this can be used in production.
 */
export type RecoveryMatch = Readonly<{ id: string; home: string; away: string; sportingWeek: number; calendarWeek: number; status: string; published: boolean }>;
export type RecoveryFixture = Readonly<{ home: string; away: string; calendarWeek: number }>;
export type RecoveryInput = Readonly<{
  format: string; activeTeams: readonly string[]; withdrawnTeams: readonly string[];
  seasonMatches: readonly RecoveryMatch[]; moves: readonly Readonly<{matchId: string; toCalendarWeek: number}>[];
  newFixtures: readonly RecoveryFixture[]; protectedThrough: number;
}>;
const fail = (message: string): never => { throw new Error(message); };
const pair = (a: string,b: string) => JSON.stringify([a,b].sort());
export function projectCalendarRecovery(input: RecoveryInput) {
  const n = input.activeTeams.length, teams = new Set(input.activeTeams), last = n-1;
  if(input.format !== 'single_round_robin' || input.withdrawnTeams.length || n < 4 || n > 100 || n%2 || teams.size !== n || [...teams].some(t=>typeof t!=='string'||!t.trim())) fail('Formato non supportato: soltanto girone unico pari senza ritiri.');
  const validWeek=(w:number)=>Number.isSafeInteger(w)&&w>=1&&w<=last;
  if(!Number.isSafeInteger(input.protectedThrough)||input.protectedThrough<0||input.protectedThrough>last) fail('Limite storico non valido.');
  const seenIds = new Set<string>(), seenPairs = new Set<string>();
  const moves = new Map<string,number>();
  for(const m of input.moves) {
    if(!m.matchId || moves.has(m.matchId)||!validWeek(m.toCalendarWeek)) fail('Spostamento non valido o duplicato.');
    moves.set(m.matchId,m.toCalendarWeek);
  }
  const calendar = new Map<number, Set<string>>(), legacy = new Map<number,Set<string>>();
  const teamCounts = new Map([...teams].map(t=>[t,0]));
  function place(map: Map<number,Set<string>>,w:number,a:string,b:string) {
    const group=map.get(w)??new Set<string>();
    if(group.has(a)||group.has(b)) fail(`Squadra duplicata nella giornata ${w}.`);
    group.add(a);group.add(b);map.set(w,group);
  }
  function count(a:string,b:string) {
    if(a===b||!teams.has(a)||!teams.has(b)) fail('Accoppiamento non valido.');
    const k=pair(a,b);if(seenPairs.has(k))fail('Accoppiamento duplicato nel girone.');
    seenPairs.add(k);teamCounts.set(a,teamCounts.get(a)!+1);teamCounts.set(b,teamCounts.get(b)!+1);
  }
  const existing = input.seasonMatches.map(m=>{
    if(!m.id||seenIds.has(m.id)||!validWeek(m.sportingWeek)||!validWeek(m.calendarWeek)||!['played','finished','walkover','scheduled','postponed'].includes(m.status)||typeof m.published!=='boolean') fail('Incontro originale non verificabile.');
    seenIds.add(m.id); count(m.home,m.away);place(legacy,m.sportingWeek,m.home,m.away);
    const calendarWeek=moves.get(m.id)??m.calendarWeek;
    if(moves.has(m.id)&&calendarWeek===m.calendarWeek)fail('Spostamento senza modifica.');
    place(calendar,calendarWeek,m.home,m.away);
    return {...m,calendarWeek};
  });
  for(const id of moves.keys())if(!seenIds.has(id))fail('Spostamento con ID sconosciuto.');
  // New fixtures intentionally have no legacy sportingWeek assignment. The new
  // processing identity is a pair key, not a match ID or an authorization token.
  const additions=input.newFixtures.map(f=>{
    if(!validWeek(f.calendarWeek))fail('Destinazione nuovo incontro non valida.');
    count(f.home,f.away);place(calendar,f.calendarWeek,f.home,f.away);
    return {...f,recoveryKey:pair(f.home,f.away),historicalSportingWeek:null,requiresSeparateProcessing:true as const};
  });
  for(let w=1;w<=last;w++)if(calendar.get(w)?.size!==n)fail(`Giornata organizzativa ${w} incompleta.`);
  if(seenPairs.size!==n*last/2||[...teamCounts.values()].some(c=>c!==last))fail('Girone incompleto.');
  return {version:'recovery-projection-v1' as const, readOnly:true as const, applyAvailable:false as const,
    existing,additions,calendarWeeks:last,totalFixtures:seenPairs.size,teamCounts:Object.fromEntries(teamCounts),
    protectedThrough:input.protectedThrough,
    historicalWeeks:Array.from({length:last},(_,i)=>({week:i+1,existingTeamCount:legacy.get(i+1)?.size??0})),
    requiredConsumers:['discipline-by-match-id','survivor-frozen-rounds','prediction-frozen-rounds','awards-and-closures','statistics-and-publication'] as const};
}
