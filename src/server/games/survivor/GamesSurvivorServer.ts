import "server-only";
import { assertPlayerWriteUnlocked } from "../../player/PlayerWriteCoordination";
import { FieldValue, type Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/src/lib/firebaseAdmin";
import { resolveSurvivorSelectedMatch } from "@/src/services/games/survivor/SurvivorMatchSelection";
import { currentRomeDateTimeKey, isSurvivorRoundClosedAt } from "@/src/services/games/survivor/SurvivorTime";
import { resolveCollectiveSurvivorRound, shouldConsumeSurvivorTeam } from "@/src/services/games/survivor/SurvivorRoundRules";
import { isSurvivorRoundMatchTerminal, resolveSurvivorWinnerUserId } from "@/src/services/games/survivor/SurvivorProgressRules";
import { gameRoundKey, gameWeekDate, gameWeekNumber } from "@/src/services/games/WeeklyGameSession";
import { survivorWeekWindow } from "@/src/services/games/survivor/SurvivorWeek";
import { getRoundReport, initialCalendarState, legacyRounds, updateCalendarState,
  type SurvivorCalendarState, type SurvivorRound, type SourceMatch, type SourceReport } from "@/src/services/games/survivor/SurvivorCalendarRounds";
import { resolveSurvivorOutcome, type SurvivorChoice, type SurvivorPlayerStatus, type SurvivorRuntime } from "@/src/types/GamesSurvivor";

const CONFIGS = "gamesSurvivorConfigs";
const ENTRIES = "gamesSurvivorEntries";
type EntryData = { userId?: string; choices?: Record<string, SurvivorChoice> };
type EditionEntry = EntryData & { id: string };
type Evaluation = { status: SurvivorPlayerStatus; usedTeamIds: string[] };
type RoundOutcome = "qualified" | "postponed" | "eliminated_result" | "eliminated_other" | "pending";
type EditionResolution = { revived: Set<number>; winnerUserId?: string };

export async function getSurvivorConfig(gameId: string) {
  const snapshot = await adminDb.collection(CONFIGS).doc(gameId).get();
  return snapshot.exists ? snapshot.data() ?? null : null;
}

export async function saveSurvivorConfig(input: { gameId: string; competitionId: string; adminUid: string }) {
  await adminDb.runTransaction(async tx => {
    await assertPlayerWriteUnlocked(adminDb, tx);
    const configRef = adminDb.collection(CONFIGS).doc(input.gameId);
    const [existing, competition, seasons] = await Promise.all([
      tx.get(configRef), tx.get(adminDb.collection("competitions").doc(input.competitionId)),
      tx.get(adminDb.collection("seasons")),
    ]);
    if (!competition.exists || competition.data()?.status !== "active") throw new Error("ACTIVE_COMPETITION_REQUIRED");
    const season = seasons.docs.find(d => d.data().competitionId === input.competitionId && (d.data().status === "active" || d.data().isCurrent === true));
    if (!season) throw new Error("ACTIVE_SEASON_REQUIRED");
    const sameEdition = existing.data()?.seasonId === season.id && existing.data()?.competitionId === input.competitionId;
    tx.set(configRef, {
      gameId: input.gameId, competitionId: input.competitionId,
      competitionName: String(competition.data()?.name ?? input.competitionId),
      seasonId: season.id, status: "active", updatedBy: input.adminUid, updatedAt: FieldValue.serverTimestamp(),
      // A new edition has no sporting-round history. Re-saving an existing one never resets it.
      ...(!sameEdition ? { startMatchweek: null, weeklyState: null } : {}),
    }, { merge: true });
  });
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}
function positive(value: unknown): number | null {
  const n=Number(value);return Number.isInteger(n) && n>0 && n<10000000 ? n:null;
}
function reportDate(value: unknown): string {
  const field=asRecord(value);
  let date: Date;
  if (typeof field.toDate === "function") date=(field.toDate as ()=>Date).call(value);
  else if (typeof value === "string" || value instanceof Date) date=new Date(value);
  else return "";
  return Number.isFinite(date.getTime()) ? currentRomeDateTimeKey(date).slice(0,10) : "";
}
function buildReports(documents: Array<{id:string;data:()=>Record<string,unknown>}>) {
  return new Map<string,SourceReport>(documents.filter(d=>d.data().status==="published").map(d=>{
    const v=d.data();return [String(v.matchId ?? d.id),{...asRecord(v.data),publishedDate:reportDate(v.publishedAt)}];
  }));
}
function realMatchweek(matches: SourceMatch[], reports: Map<string,SourceReport>) {
  const nums=[...new Set(matches.flatMap(m=>{const n=positive(m.matchweek);return n===null?[]:[n];}))].sort((a,b)=>a-b);
  return nums.find(n=>matches.filter(m=>Number(m.matchweek)===n).some(m=>!isSurvivorRoundMatchTerminal({
    matchStatus:String(m.status??""),reportStatus:String(reports.get(m.id)?.status??""),
  }))) ?? nums.at(-1) ?? null;
}

async function prepareRuntime(tx:Transaction, gameId:string, uid:string) {
  const configRef=adminDb.collection(CONFIGS).doc(gameId);
  const [configSnapshot,seasons]=await Promise.all([tx.get(configRef),tx.get(adminDb.collection("seasons"))]);
  const config=configSnapshot.data();
  if (!config) throw new Error("SURVIVOR_NOT_CONFIGURED");
  const competitionId=String(config.competitionId??"");
  const season=seasons.docs.find(d=>d.data().competitionId===competitionId && (d.data().status==="active" || d.data().isCurrent===true));
  if (!season) throw new Error("ACTIVE_SEASON_REQUIRED");
  const [matchDocs,teamDocs,reportDocs,entryDocs]=await Promise.all([
    tx.get(adminDb.collection("matches").where("seasonId","==",season.id)),
    tx.get(adminDb.collection("teams")),tx.get(adminDb.collection("matchReports")),tx.get(adminDb.collection(ENTRIES)),
  ]);
  const matches:SourceMatch[]=matchDocs.docs.map(d=>({...d.data(),id:d.id}));
  const published=matches.filter(m=>m.published!==false);
  const reports=buildReports(reportDocs.docs);
  const entries:EditionEntry[]=entryDocs.docs.map(d=>({...d.data() as EntryData,id:d.id})).filter(e=>e.id.startsWith(`${gameId}_${season.id}_`));
  const now=currentRomeDateTimeKey();
  const today=now.slice(0,10);
  const initialWindow=survivorWeekWindow(today);
  const weekNumber=gameWeekNumber(today);
  if (!initialWindow || weekNumber===null) throw new Error("INVALID_GAME_DATE");
  const legacyCurrent=realMatchweek(published,reports);
  const historicNumbers=entries.flatMap(e=>Object.keys(e.choices??{}).filter(k=>/^mw\d+$/.test(k)).map(k=>positive(k.slice(2))).filter((n):n is number=>n!==null));
  // Existing choices provide a fallback start when old configurations lack it.
  const legacyStart=(config.seasonId===season.id ? positive(config.startMatchweek):null) ??
    (historicNumbers.length?Math.min(...historicNumbers):null);
  const stored=config.weeklyState as SurvivorCalendarState | null | undefined;
  if (stored && stored.seasonId===season.id && (!Array.isArray(stored.rounds) || survivorWeekWindow(stored.startDate)?.monday !== stored.startDate ||
      (stored.fullWeekFrom !== undefined && survivorWeekWindow(stored.fullWeekFrom)?.monday !== stored.fullWeekFrom) ||
      (stored.legacyRounds!==null && !Array.isArray(stored.legacyRounds)))) throw new Error("SURVIVOR_STATE_INVALID");
  const state0=stored?.seasonId===season.id ? stored : initialCalendarState({
    seasonId:season.id,now,matches:published,entries,legacyStart,legacyCurrent,
  });
  const state=updateCalendarState({state:state0,now,matches,reports,entries,legacyStart,legacyCurrent});
  const window=survivorWeekWindow(today, initialWindow.monday >= (state.fullWeekFrom ?? state.startDate))!;
  const beforeCutover=today<state.startDate;
  let rounds:SurvivorRound[];
  let current:SurvivorRound|undefined;
  if (beforeCutover && state.legacyRounds===null && legacyStart!==null && legacyCurrent!==null) {
    // A genuinely active legacy week is finished under its original key.
    rounds=legacyRounds(published,legacyStart,Math.max(legacyCurrent,...historicNumbers));
    current=rounds.find(r=>r.number===legacyCurrent);
    // Do not open a future sporting round during the transition.
    const legacyWindow=survivorWeekWindow(today,false)!;
    if (current && !current.matches.some(m=>m.date>=legacyWindow.monday && m.date<legacyWindow.endExclusive)) current=undefined;
  } else {
    rounds=[...(state.legacyRounds??[]),...state.rounds];
    current=state.rounds.find(r=>r.number===weekNumber);
  }
  const own=entries.find(e=>e.userId===uid);
  const edition=resolveEdition(entries,rounds,reports,now);
  let evaluation=evaluateEntry(own??{choices:{}},rounds,reports,now,edition.revived);
  if (edition.winnerUserId===uid) evaluation={...evaluation,status:"winner"};
  // No fixtures means no new round and no missed-choice elimination.
  const roundNumber=current?.number??weekNumber;
  const sessionId=gameRoundKey(roundNumber);
  const closesAtLabel=current?.closesAt??`${window.endExclusive} 00:00`;
  const selectable=current?.matches.some(m=>!current!.neutralIds.includes(m.id))??false;
  const isLocked=!current || !selectable || today>=window.endExclusive || now>=closesAtLabel;
  const teams=new Map(teamDocs.docs.map(d=>[d.id,d.data()]));
  const liveById=new Map(matches.map(m=>[m.id,m]));
  const runtime:SurvivorRuntime={
    gameId,competitionId,competitionName:String(config.competitionName??competitionId),
    seasonId:season.id,seasonName:String(season.data().name??season.id),
    matchweek:roundNumber,sessionId,weekEndExclusive:window.endExclusive,closesAtLabel,isLocked,
    canEdit:!isLocked && ["active","qualified"].includes(evaluation.status),
    status:evaluation.status,
    matches:(current?.matches??[]).map(m=>{
      const home=teams.get(m.homeTeamId),away=teams.get(m.awayTeamId),live=liveById.get(m.id);
      const neutral=current!.neutralIds.includes(m.id);
      const currentDate=!neutral && live ? String(live.date??m.date):m.date;
      const currentTime=!neutral && live ? String(live.time??m.time):m.time;
      return {id:m.id,homeTeamId:m.homeTeamId,awayTeamId:m.awayTeamId,
        homeTeamName:String(home?.aliasName??home?.name??"Casa"),awayTeamName:String(away?.aliasName??away?.name??"Ospite"),
        homeTeamLogoUrl:typeof home?.logoUrl==="string"?home.logoUrl:undefined,
        awayTeamLogoUrl:typeof away?.logoUrl==="string"?away.logoUrl:undefined,
        date:currentDate,time:currentTime,selectable:!neutral};
    }),
    choice:current ? own?.choices?.[sessionId]??null:null,usedTeamIds:evaluation.usedTeamIds,
  };
  return {runtime,configRef,state,stateChanged:config.seasonId!==season.id || JSON.stringify(stored??null)!==JSON.stringify(state),seasonChanged:config.seasonId!==season.id};
}

function stageState(tx:Transaction, prepared:Awaited<ReturnType<typeof prepareRuntime>>) {
  if (prepared.stateChanged) tx.update(prepared.configRef,{weeklyState:prepared.state,weeklyStateUpdatedAt:FieldValue.serverTimestamp(),...(prepared.seasonChanged?{seasonId:prepared.runtime.seasonId,startMatchweek:null}:{})});
}
export async function getSurvivorRuntime(gameId:string,uid:string):Promise<SurvivorRuntime> {
  return adminDb.runTransaction(async tx=>{
    await assertPlayerWriteUnlocked(adminDb, tx);
    const prepared=await prepareRuntime(tx,gameId,uid);
    stageState(tx,prepared);
    return prepared.runtime;
  });
}
export async function saveSurvivorChoice(gameId:string,uid:string,teamId:string,matchId?:string,sessionId?:string) {
  await adminDb.runTransaction(async tx=>{
    await assertPlayerWriteUnlocked(adminDb, tx);
    // Read the same round, configuration, entries and fixtures in the write
    // transaction; stale clients and calendar/edition races cannot redirect a pick.
    const prepared=await prepareRuntime(tx,gameId,uid);
    const {runtime}=prepared;
    if ((gameWeekDate(runtime.matchweek)!==null && sessionId!==runtime.sessionId) ||
        (sessionId && sessionId!==runtime.sessionId)) throw new Error("STALE_SURVIVOR_ROUND");
    if (runtime.isLocked || isSurvivorRoundClosedAt(runtime.closesAtLabel)) throw new Error("ROUND_LOCKED");
    if (!runtime.canEdit) throw new Error("PLAYER_NOT_ACTIVE");
    if (runtime.usedTeamIds.includes(teamId)) throw new Error("TEAM_ALREADY_USED");
    const match=resolveSurvivorSelectedMatch(runtime.matches.filter(m=>m.selectable!==false),teamId,matchId);
    const key=gameRoundKey(runtime.matchweek);
    const choice:SurvivorChoice={matchweek:runtime.matchweek,matchId:match.id,teamId,
      teamName:match.homeTeamId===teamId?match.homeTeamName:match.awayTeamName,
      ...(gameWeekDate(runtime.matchweek)?{sessionId:key}:{})};
    const ref=adminDb.collection(ENTRIES).doc(`${gameId}_${runtime.seasonId}_${uid}`);
    const exact=await tx.get(ref);
    // The full choices map is preserved; never rename mwN or change existing selections.
    const existing=exact.data() as EntryData|undefined;
    if (isSurvivorRoundClosedAt(runtime.closesAtLabel)) throw new Error("ROUND_LOCKED");
    stageState(tx,prepared);
    tx.set(ref,{gameId,userId:uid,competitionId:runtime.competitionId,seasonId:runtime.seasonId,
      choices:{...(existing?.choices??{}),[key]:choice},updatedAt:FieldValue.serverTimestamp(),
      ...(!exact.exists?{createdAt:FieldValue.serverTimestamp()}:{})},{merge:true});
  });
}

function finite(value:unknown):number|undefined {return typeof value==="number"&&Number.isFinite(value)?value:undefined;}
function roundOutcome(entry:EntryData,round:SurvivorRound,reports:Map<string,SourceReport>,now:string):RoundOutcome {
  const choice=entry.choices?.[gameRoundKey(round.number)];
  // Results must not settle or consume a team while this session is editable.
  if (now<round.closesAt) return "pending";
  if (!choice) {
    // Entire round cancelled/rescheduled: no user may be penalized for a void round.
    return round.matches.every(m=>round.neutralIds.includes(m.id)) && gameWeekDate(round.number) ? "postponed":"eliminated_other";
  }
  const selected=round.matches.find(m=>m.id===choice.matchId);
  if (!selected) return "eliminated_other";
  if (selected.homeTeamId!==choice.teamId && selected.awayTeamId!==choice.teamId) return "eliminated_other";
  const report=getRoundReport(round,selected,reports);
  if (!report) return "pending";
  const outcome=resolveSurvivorOutcome({selectedTeamId:choice.teamId,homeTeamId:selected.homeTeamId,awayTeamId:selected.awayTeamId,
    status:String(report.status??""),homeScore:finite(report.homeScore),awayScore:finite(report.awayScore)});
  return outcome==="eliminated"?"eliminated_result":outcome;
}
function evaluateEntry(entry:EntryData,rounds:SurvivorRound[],reports:Map<string,SourceReport>,now:string,revived:ReadonlySet<number>):Evaluation {
  const usedTeamIds:string[]=[];
  for(const round of rounds) {
    const outcome=roundOutcome(entry,round,reports,now);
    if(outcome==="pending")return {status:now<round.closesAt?"active":"waiting_result",usedTeamIds};
    const choice=entry.choices?.[gameRoundKey(round.number)];
    if(choice && shouldConsumeSurvivorTeam(outcome==="eliminated_result"?"eliminated":outcome==="qualified"?"qualified":"postponed"))usedTeamIds.push(choice.teamId);
    if(outcome==="eliminated_other" || (outcome==="eliminated_result" && !revived.has(round.number)))return {status:"eliminated",usedTeamIds};
  }
  return {status:"qualified",usedTeamIds};
}
function resolveEdition(entries:EditionEntry[],rounds:SurvivorRound[],reports:Map<string,SourceReport>,now:string):EditionResolution {
  const revived=new Set<number>();
  let active=[...entries];
  const winner=()=>resolveSurvivorWinnerUserId({totalEntries:entries.length,activeUserIds:active.map(e=>String(e.userId??""))});
  for(const round of rounds) {
    const before=winner();if(before)return {revived,winnerUserId:before};
    if(active.length<=1)break;
    const resolution=resolveCollectiveSurvivorRound(active.map(e=>roundOutcome(e,round,reports,now)));
    if(resolution.pending)break;
    if(resolution.reviveAll){revived.add(round.number);continue;}
    active=active.filter((_,index)=>resolution.survivingIndexes.includes(index));
    const after=winner();if(after)return {revived,winnerUserId:after};
  }
  return {revived};
}
