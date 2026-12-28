"use client";

import { useEffect, useState } from "react";
import {
  collection, doc, onSnapshot, query, where,
} from "firebase/firestore";
import { db, auth } from "@/src/lib/firebase";
import { FirebaseSeasonPlayerRepository } from "@/src/services/player/FirebaseSeasonPlayerRepository";
import { FirebasePlayerRepository } from "@/src/services/player/FirebasePlayerRepository";
import { isPresidentWebLineupGuest, type IdentityChoice } from "@/src/services/player/lineupGuestIdentity";

type MatchItem = {
  id: string; date: string; time: string;
  homeTeamId: string; awayTeamId: string;
};
type RosterItem = { id: string; name: string };
type LineupData = Record<string, unknown>;
type Side = "home" | "away";

type IdentityHistory = { season: string; teams: string[]; status: string; appearances?: number; goals?: number };
type IdentityCandidate = { id: string; firstName: string; lastName: string; birthYear: number | null;
  competition: string; selectable: boolean; photoUrl: string | null; history: IdentityHistory[] };
type IdentityPrompt = { mode: "roster" | "temporary"; guestId: string; guestSnapshot: string; matchId: string; side: Side; candidates: IdentityCandidate[]; writesAllowed: boolean; previewChoice?: string };

function guestIdentitySnapshot(guest: Record<string, unknown>) {
  return JSON.stringify([guest.name, guest.firstName, guest.lastName, guest.birthYear, guest.role, guest.shirtNumber]);
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}
function ids(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}
function sideData(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}


function todayInRome(): string {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Rome",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}
export default function AdminManualLineupsCard({ seasonId }: { seasonId?: string }) {
  const [matches, setMatches] = useState<MatchItem[]>([]);
  const [today, setToday] = useState(todayInRome);

  useEffect(() => {
    const interval = window.setInterval(() => {
      setToday(todayInRome());
    }, 60_000);
    return () => window.clearInterval(interval);
  }, []);
  const [matchId, setMatchId] = useState("");
  const [side, setSide] = useState<Side>("home");
  const [lineup, setLineup] = useState<LineupData | null>(null);
  const [teams, setTeams] = useState<Record<string, string>>({});
  const [rosters, setRosters] = useState<Record<string, RosterItem[]>>({});
  const [draftSelectedIds, setDraftSelectedIds] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [dirty, setDirty] = useState(false);
  const [draftGoalkeeperId, setDraftGoalkeeperId] = useState("");
  const [guestGoalkeeper, setGuestGoalkeeper] = useState("");
  const [goalkeeperSurname, setGoalkeeperSurname] = useState("");
  const [goalkeeperChoice, setGoalkeeperChoice] = useState<"" | "existing" | "new">("");
  const [goalkeeperFirstName, setGoalkeeperFirstName] = useState("");
  const [goalkeeperWizard, setGoalkeeperWizard] = useState(false);
  const [editingGuestId, setEditingGuestId] = useState("");
  const [guestLastName, setGuestLastName] = useState("");
  const [guestFirstName, setGuestFirstName] = useState("");
  const [guestBirthYear, setGuestBirthYear] = useState("");
  const [guestRole, setGuestRole] = useState("");
  const [guestShirtNumber, setGuestShirtNumber] = useState("");
  const [identityPrompt, setIdentityPrompt] = useState<IdentityPrompt | null>(null);
  const [currentYear] = useState(() => new Date().getFullYear());
  const [newIdentityYear, setNewIdentityYear] = useState("");
  const [registerNewIdentity, setRegisterNewIdentity] = useState(false);
  function closeIdentityPrompt() {
    setIdentityPrompt(null); setNewIdentityYear(""); setRegisterNewIdentity(false);
  }

  useEffect(() => {
    if (!seasonId) return;
    return onSnapshot(query(collection(db, "matches"), where("seasonId", "==", seasonId)),
      (snapshot) => setMatches(snapshot.docs.flatMap((entry) => {
        const data = entry.data();
        if (!data.homeTeamId || !data.awayTeamId) return [];
        return [{ id: entry.id, date: asString(data.date), time: asString(data.time),
          homeTeamId: asString(data.homeTeamId), awayTeamId: asString(data.awayTeamId) }];
      }).sort((a, b) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`))),
      () => setError("Impossibile caricare le partite."));
  }, [seasonId]);

  useEffect(() => {
    if (!seasonId) return;
    let active = true;
    Promise.all([
      FirebaseSeasonPlayerRepository.getAll(),
      FirebasePlayerRepository.getAllWithPrivate(),
    ]).then(([assignments, players]) => {
      if (!active) return;
      const byId = new Map(players.map((p) => [p.id, p]));
      const result: Record<string, RosterItem[]> = {};
      for (const assignment of assignments) {
        if (assignment.seasonId !== seasonId || assignment.status !== "active") continue;
        const player = byId.get(assignment.playerId);
        if (!player) continue;
        const name = `${player.lastName} ${player.firstName}`.trim();
        (result[assignment.teamId] ??= []).push({ id: player.id, name });
      }
      for (const values of Object.values(result)) values.sort((a, b) => a.name.localeCompare(b.name, "it"));
      setRosters(result);
    }).catch(() => setError("Impossibile caricare le rose stagionali."));
    return () => { active = false; };
  }, [seasonId]);

  useEffect(() => onSnapshot(collection(db, "teams"), (snapshot) => {
    setTeams(Object.fromEntries(snapshot.docs.map((item) => {
      const data = item.data();
      return [item.id, asString(data.aliasName) || asString(data.name) || item.id];
    })));
  }, () => setError("Impossibile caricare i nomi delle squadre.")), []);

  useEffect(() => {
    if (!matchId) return;
    return onSnapshot(doc(db, "matchLineups", matchId), (snapshot) => {
      setLineup(snapshot.exists() ? snapshot.data() : {});
    }, () => setError("Impossibile leggere la formazione."));
  }, [matchId]);

  const selectableMatches = matches.filter((entry) => entry.date === today);
  const match = selectableMatches.find((entry) => entry.id === matchId);
  const teamId = match ? (side === "home" ? match.homeTeamId : match.awayTeamId) : "";
  const roster = rosters[teamId] ?? [];
  const currentSide = sideData(lineup?.[side]);
  const savedIds = ids(currentSide.playerIds);
  const guests = Array.isArray(currentSide.guestPlayers) ? currentSide.guestPlayers : [];
  const approvedGuestIds = ids(currentSide.approvedGuestIds);
  const approvedGuests = guests.map(sideData).filter((guest) => approvedGuestIds.includes(asString(guest.id)));
  const savedGoalkeeper = sideData(currentSide.goalkeeper);
  const storedGoalkeeperId = asString(currentSide.goalkeeperId) ||
    (savedGoalkeeper.kind === "guest" ? asString(savedGoalkeeper.guestPlayerId) :
      savedGoalkeeper.kind === "roster" ? asString(savedGoalkeeper.playerId) : "");
  const selectedIds = dirty ? draftSelectedIds : savedIds;
  const goalkeeperId = dirty ? draftGoalkeeperId : storedGoalkeeperId;
  const normalizedSurname = goalkeeperSurname.trim().toLocaleLowerCase("it");
  const surnameMatches = roster.filter((player) => selectedIds.includes(player.id) &&
    player.name.split(" ")[0]?.toLocaleLowerCase("it") === normalizedSurname);
  const newGoalkeeperName = [goalkeeperSurname.trim(), goalkeeperFirstName.trim()].filter(Boolean).join(" ");
  const goalkeeperNeedsReplacement = Boolean(storedGoalkeeperId && !selectedIds.includes(storedGoalkeeperId) &&
    !guests.some((guest) => sideData(guest).id === storedGoalkeeperId) && !goalkeeperId && !guestGoalkeeper);
  const eligibleGuestGoalkeepers = approvedGuests.filter((guest) => asString(guest.id));
  const visibleRoster = roster.filter((player) =>
    player.name.toLocaleLowerCase("it").includes(search.trim().toLocaleLowerCase("it")));


  function beginGuestEdit(guest: Record<string, unknown>) {
    setEditingGuestId(asString(guest.id));
    setGuestLastName(asString(guest.lastName));
    setGuestFirstName(asString(guest.firstName));
    setGuestBirthYear(guest.birthYear == null ? "" : String(guest.birthYear));
    setGuestRole(asString(guest.role));
    setGuestShirtNumber(guest.shirtNumber == null ? "" : String(guest.shirtNumber));
    setError(""); setSuccess("");
  }

  async function saveGuestName() {
    if (!match || !teamId || !seasonId || !editingGuestId || busy) return;
    if (dirty) { setError("Salva o annulla prima le altre modifiche alla formazione."); return; }
    const guest = guests.map(sideData).find((entry) => asString(entry.id) === editingGuestId);
    if (!guest) { setError("Giocatore provvisorio non piÃ¹ presente. Aggiorna la pagina."); return; }
    if (!guestLastName.trim() || !guestFirstName.trim() || !guestRole) {
      setError("Nome, cognome e ruolo sono obbligatori.");
      return;
    }
    setBusy(true); setError(""); setSuccess("");
    try {
      const user = auth.currentUser;
      if (!user) throw new Error("Devi effettuare l'accesso come amministratore.");
      const token = await user.getIdToken();
      const response = await fetch("/api/admin/lineups", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: "rename_guest", matchId: match.id, seasonId, teamId, side,
          guestId: editingGuestId, expectedGuestName: asString(guest.name),
          lastName: guestLastName.trim(), firstName: guestFirstName.trim(),
          birthYear: guestBirthYear, role: guestRole || undefined, shirtNumber: guestShirtNumber }),
      });
      const result = await response.json() as { ok?: boolean; error?: string };
      if (!response.ok || !result.ok) throw new Error(result.error ?? "Correzione non riuscita.");
      setEditingGuestId(""); setGuestFirstName(""); setGuestLastName("");
      setGuestBirthYear(""); setGuestShirtNumber("");
      setSuccess("Dati del giocatore aggiornati per questa partita.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Correzione non riuscita.");
    } finally { setBusy(false); }
  }

  async function approveGuest(guestId: string, identity?: IdentityChoice, confirmUnmatched = false) {
    if (!match || !teamId || !seasonId || busy || dirty) return;
    const guest = guests.map(sideData).find((entry) => asString(entry.id) === guestId);
    if (!guest || approvedGuestIds.includes(guestId)) return;
    if ((identity || confirmUnmatched) && (!identityPrompt || identityPrompt.mode !== "temporary" || identityPrompt.guestId !== guestId || identityPrompt.matchId !== match.id || identityPrompt.side !== side || identityPrompt.guestSnapshot !== guestIdentitySnapshot(guest))) {
      closeIdentityPrompt(); setError("Dati del giocatore cambiati: ripeti la verifica dell'identità."); return;
    }
    if (confirmUnmatched && identityPrompt?.candidates.length !== 0) return;
    // A read-only environment may exercise the UI, but must never send a mutation.
    if ((identity || confirmUnmatched) && identityPrompt && !identityPrompt.writesAllowed) {
      const candidate = identity?.kind === "existing" ? identityPrompt.candidates.find(item => item.id === identity.playerId && item.selectable) : undefined;
      if (identity?.kind === "existing" && !candidate) return;
      const previewChoice = candidate ? `${candidate.lastName} ${candidate.firstName} (profilo esistente)` : identity?.kind === "new" ? `${isPresidentWebLineupGuest(guestId) ? "Omonimo provvisorio" : "Nuovo omonimo"}, anno ${identity.birthYear}` : "Nessun omonimo: conferma nuovo nominativo";
      setError(""); setSuccess("");
      setIdentityPrompt({...identityPrompt, previewChoice});
      return;
    }
    const structured = !!asString(guest.firstName).trim() && !!asString(guest.lastName).trim();
    if (!structured) { setError("Compila nome e cognome prima di approvare il giocatore."); return; }
    setBusy(true); setError(""); setSuccess("");
    try {
      const user = auth.currentUser;
      if (!user) throw new Error("Devi effettuare l'accesso come amministratore.");
      const token = await user.getIdToken();
      const response = await fetch("/api/admin/season-roster-registry", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: "approve_lineup_guest", matchId: match.id, seasonId, teamId,
          side, guestId, expectedGuestName: asString(guest.name), expectedGuestIdentity: guestIdentitySnapshot(guest), identity, identityPreview: !identity && !confirmUnmatched }),
      });
      const result = await response.json() as { ok?: boolean; error?: string; code?: string; candidates?: IdentityCandidate[]; writesAllowed?: boolean };
      if (((response.ok && result.code === "IDENTITY_PREVIEW") || (response.status === 409 && result.code === "IDENTITY_CHOICE_REQUIRED")) && Array.isArray(result.candidates)) {
        setIdentityPrompt({mode: "temporary", guestId, guestSnapshot: guestIdentitySnapshot(guest), matchId: match.id, side, candidates: result.candidates, writesAllowed: result.writesAllowed === true});
        setNewIdentityYear(guest.birthYear == null ? "" : String(guest.birthYear)); setRegisterNewIdentity(false); return;
      }
      if (!identity && !confirmUnmatched && response.ok) throw new Error("Risposta inattesa alla verifica preventiva: aggiorna la pagina.");
      if (!response.ok || !result.ok) throw new Error(result.error ?? "Approvazione non riuscita.");
      closeIdentityPrompt();
      setSuccess("Giocatore approvato per questa partita: ora è selezionabile come portiere.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Approvazione non riuscita.");
    } finally { setBusy(false); }
  }

  async function insertGuestInRoster(guestId: string, identity?: IdentityChoice, confirmUnmatched = false) {
    if (!match || !teamId || !seasonId || busy || dirty) return;
    const guest = guests.map(sideData).find(entry => asString(entry.id) === guestId);
    if (!guest) return;
    if (!asString(guest.firstName).trim() || !asString(guest.lastName).trim() ||
        !asString(guest.role)) {
      setError("Prima di inserire in lista compila nome, cognome e ruolo. Anno di nascita e numero di maglia sono facoltativi.");
      return;
    }
    if (identity || confirmUnmatched) {
      if (!identityPrompt || identityPrompt.mode !== "roster" || identityPrompt.guestId !== guestId || identityPrompt.matchId !== match.id || identityPrompt.side !== side ||
          identityPrompt.guestSnapshot !== guestIdentitySnapshot(guest)) {
        closeIdentityPrompt(); setError("Dati del giocatore cambiati: ripeti la verifica dell'identità."); return;
      }
    }
    if (confirmUnmatched && identityPrompt?.candidates.length !== 0) return;
    // A read-only environment may exercise the UI, but must never send a mutation.
    if ((identity || confirmUnmatched) && identityPrompt && !identityPrompt.writesAllowed) {
      const candidate = identity?.kind === "existing" ? identityPrompt.candidates.find(item => item.id === identity.playerId && item.selectable) : undefined;
      if (identity?.kind === "existing" && !candidate) return;
      const previewChoice = candidate ? `${candidate.lastName} ${candidate.firstName} (profilo esistente)` : identity?.kind === "new" ? `Nuovo omonimo, anno ${identity.birthYear}` : "Nessun omonimo: conferma nuovo nominativo";
      setError(""); setSuccess("");
      setIdentityPrompt({...identityPrompt, previewChoice});
      return;
    }
    setBusy(true); setError(""); setSuccess("");
    try {
      const user = auth.currentUser;
      if (!user) throw new Error("Accesso amministratore richiesto.");
      const token = await user.getIdToken();
      const response = await fetch("/api/admin/season-roster-registry", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: "register_lineup_guest", matchId: match.id, seasonId, teamId,
          side, guestId, expectedGuestName: asString(guest.name), expectedGuestIdentity: guestIdentitySnapshot(guest), identity, identityPreview: !identity && !confirmUnmatched }),
      });
      const result = await response.json() as { ok?: boolean; error?: string; code?: string; candidates?: IdentityCandidate[]; writesAllowed?: boolean };
      if (((response.ok && result.code === "IDENTITY_PREVIEW") || (response.status === 409 && result.code === "IDENTITY_CHOICE_REQUIRED")) && Array.isArray(result.candidates)) {
        setIdentityPrompt({ mode: "roster", guestId, guestSnapshot: guestIdentitySnapshot(guest), matchId: match.id, side, candidates: result.candidates, writesAllowed: result.writesAllowed === true });
        setNewIdentityYear(guest.birthYear == null ? "" : String(guest.birthYear));
        setRegisterNewIdentity(false);
        return;
      }
      if (!identity && !confirmUnmatched && response.ok) throw new Error("Risposta inattesa alla verifica preventiva: aggiorna la pagina.");
      if (!response.ok || !result.ok) throw new Error(result.error ?? "Iscrizione non riuscita.");
      closeIdentityPrompt();
      setSuccess("Giocatore inserito nella rosa stagionale e nella formazione.");
      try {
      const [assignments, players] = await Promise.all([
        FirebaseSeasonPlayerRepository.getAll(), FirebasePlayerRepository.getAllWithPrivate(),
      ]);
      const byId = new Map(players.map(player => [player.id, player]));
      const next: Record<string, RosterItem[]> = {};
      for (const assignment of assignments) {
        if (assignment.seasonId !== seasonId || assignment.status !== "active") continue;
        const player = byId.get(assignment.playerId);
        if (!player) continue;
        (next[assignment.teamId] ??= []).push({ id: player.id, name: `${player.lastName} ${player.firstName}`.trim() });
      }
      for (const values of Object.values(next)) values.sort((a, b) => a.name.localeCompare(b.name, "it"));
      setRosters(next);
      } catch {
        setError("Iscrizione completata, ma aggiornamento della rosa non riuscito. Ricarica la pagina.");
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Iscrizione non riuscita.");
    } finally { setBusy(false); }
  }

  async function deleteGuest(guestId: string) {
    if (!match || !teamId || !seasonId || busy) return;
    if (dirty) { setError("Salva o annulla prima le altre modifiche alla formazione."); return; }
    const guest = guests.map(sideData).find((entry) => asString(entry.id) === guestId);
    if (!guest) return;
    if (!window.confirm(`Eliminare ${asString(guest.name)} dalla formazione di questa partita?\nL'operazione non elimina alcun giocatore dall'archivio.`)) return;
    setBusy(true); setError(""); setSuccess("");
    try {
      const user = auth.currentUser;
      if (!user) throw new Error("Devi effettuare l'accesso come amministratore.");
      const token = await user.getIdToken();
      const response = await fetch("/api/admin/lineups", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: "delete_guest", matchId: match.id, seasonId, teamId,
          side, guestId, expectedGuestName: asString(guest.name) }),
      });
      const result = await response.json() as { ok?: boolean; error?: string };
      if (!response.ok || !result.ok) throw new Error(result.error ?? "Eliminazione non riuscita.");
      if (editingGuestId === guestId) setEditingGuestId("");
      setSuccess("Voce errata eliminata dalla formazione della partita.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Eliminazione non riuscita.");
    } finally { setBusy(false); }
  }

  function resetToSaved() {
    setDraftSelectedIds(savedIds); setDraftGoalkeeperId(storedGoalkeeperId); setGuestGoalkeeper("");
    setGoalkeeperWizard(false); setDirty(false); setSuccess("");
  }
  function toggle(playerId: string) {
    if (selectedIds.includes(playerId) && goalkeeperId === playerId) {
      setDraftGoalkeeperId(""); setGoalkeeperWizard(true);
      setGoalkeeperSurname(""); setGoalkeeperFirstName(""); setGoalkeeperChoice("");
    }
    if (!dirty) setDraftGoalkeeperId(goalkeeperId === playerId ? "" : goalkeeperId);
    setDirty(true); setSuccess("");
    setDraftSelectedIds(selectedIds.includes(playerId)
      ? selectedIds.filter((id) => id !== playerId) : [...selectedIds, playerId]);
  }

  async function save() {
    if (!match || !teamId || !seasonId || !lineup || busy) return;
    if (selectedIds.some((id) => !roster.some((player) => player.id === id))) {
      setError("Sono presenti giocatori non appartenenti alla rosa attiva."); return;
    }
    if (goalkeeperWizard || goalkeeperNeedsReplacement) {
      setError("Prima di salvare indica chi giocherÃ  in porta."); return;
    }
    if (goalkeeperId && !selectedIds.includes(goalkeeperId) && !eligibleGuestGoalkeepers.some((g) => g.id === goalkeeperId) && goalkeeperId !== storedGoalkeeperId && !guestGoalkeeper) {
      setError("Il portiere selezionato non Ã¨ nella formazione."); return;
    }
    setBusy(true); setError(""); setSuccess("");
    try {
      const user = auth.currentUser;
      if (!user) throw new Error("Devi effettuare l'accesso come amministratore.");
      const token = await user.getIdToken();
      const response = await fetch("/api/admin/lineups", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ matchId: match.id, seasonId, teamId, side,
          playerIds: selectedIds, expectedPlayerIds: savedIds,
          goalkeeperId: goalkeeperId || null, expectedGoalkeeperId: storedGoalkeeperId || null,
          guestGoalkeeperName: guestGoalkeeper || null }),
      });
      const result = await response.json() as { ok?: boolean; error?: string };
      if (!response.ok || !result.ok) throw new Error(result.error ?? "Salvataggio non riuscito.");
      setDirty(false); setGoalkeeperWizard(false); setGuestGoalkeeper("");
      setSuccess("Formazione e portiere salvati su Firebase.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Salvataggio non riuscito.");
    } finally { setBusy(false); }
  }

  return (
    <section className="rounded-[18px] border border-[#06142E]/10 bg-white p-5">
      <h2 className="text-lg font-black uppercase text-[#06142E]">Gestione manuale formazioni</h2>
      <p className="mt-1 text-xs font-semibold text-[#06142E]/55">Seleziona una partita, poi aggiungi o rimuovi giocatori dalla rosa della squadra.</p>
      <p className="mt-2 text-xs font-semibold text-[#06142E]/55">Solo partite del giorno corrente (ora italiana).</p>
      <label className="mt-4 block text-xs font-bold">Partita
        <select value={matchId} disabled={busy} onChange={(event) => { closeIdentityPrompt(); setError(""); setMatchId(event.target.value); setDirty(false); setGoalkeeperWizard(false); setGuestGoalkeeper(""); setEditingGuestId(""); setSuccess(""); }}
          className="mt-1 w-full rounded-lg border p-2 text-sm">
          <option value="">Seleziona partita</option>
          {selectableMatches.map((item) => <option key={item.id} value={item.id}>
            {item.time} - {teams[item.homeTeamId] ?? item.homeTeamId} v {teams[item.awayTeamId] ?? item.awayTeamId}
          </option>)}
        </select>
      </label>
      {selectableMatches.length === 0 && (
        <p className="mt-3 text-sm font-semibold text-[#06142E]/60">Nessuna partita in programma oggi per questa competizione.</p>
      )}
      {match && <>
        <label className="mt-3 block text-xs font-bold">Squadra
          <select value={side} disabled={busy} onChange={(event) => { closeIdentityPrompt(); setError(""); setSide(event.target.value as Side); setDirty(false); setGoalkeeperWizard(false); setGuestGoalkeeper(""); setEditingGuestId(""); setSuccess(""); }}
            className="mt-1 w-full rounded-lg border p-2 text-sm">
            <option value="home">{teams[match.homeTeamId] ?? match.homeTeamId}</option>
            <option value="away">{teams[match.awayTeamId] ?? match.awayTeamId}</option>
          </select>
        </label>
        <p className="mt-3 text-xs font-bold">Giocatori selezionati: {selectedIds.length}{guests.length ? ` - Ospiti WhatsApp conservati: ${guests.length}` : ""}</p>
        <p className="mt-3 text-xs font-bold text-[#06142E]">Portiere designato: {roster.find((p) => p.id === goalkeeperId)?.name ||
          (guests.find((g) => sideData(g).id === goalkeeperId) ? asString(sideData(guests.find((g) => sideData(g).id === goalkeeperId)).name) : "Da indicare")}</p>
        {!goalkeeperWizard && !guestGoalkeeper && <label className="mt-2 block text-xs font-bold">Scegli il portiere tra i convocati
          <select className="mt-1 w-full rounded-lg border p-2 text-sm" value={goalkeeperId}
            disabled={busy || !!identityPrompt} onChange={(event) => { setDraftSelectedIds(selectedIds); setDraftGoalkeeperId(event.target.value); setDirty(true); }}>
            <option value="">Nessuno selezionato</option>
            {roster.filter((p) => selectedIds.includes(p.id)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            {eligibleGuestGoalkeepers.map((guest) => <option key={asString(guest.id)} value={asString(guest.id)}>
              {asString(guest.name)} (provvisorio approvato)
            </option>)}
          </select>
        </label>}
        {(goalkeeperWizard || goalkeeperNeedsReplacement) && <div className="mt-3 rounded-xl border border-amber-300 bg-amber-50 p-3 space-y-2">
          <p className="text-sm font-black">Chi giocherÃ  in porta per questa partita?</p>
          <input value={goalkeeperSurname} onChange={(e) => { setGoalkeeperSurname(e.target.value); setGoalkeeperChoice(""); }}
            placeholder="Cognome del portiere" className="w-full rounded-lg border p-2 text-sm" />
          {!!goalkeeperSurname.trim() && (surnameMatches.length > 0 ? <>
            <p className="text-xs">Il cognome Ã¨ giÃ  presente. Si tratta dello stesso giocatore o di un omonimo?</p>
            <label className="block text-xs"><input type="radio" checked={goalkeeperChoice === "existing"}
              onChange={() => setGoalkeeperChoice("existing")}/> Giocatore giÃ  presente</label>
            {goalkeeperChoice === "existing" && <select className="w-full rounded-lg border p-2 text-sm" value={goalkeeperId}
              onChange={(e) => setDraftGoalkeeperId(e.target.value)}>
              <option value="">Scegli il giocatore</option>
              {surnameMatches.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>}
            <label className="block text-xs"><input type="radio" checked={goalkeeperChoice === "new"}
              onChange={() => { setGoalkeeperChoice("new"); setDraftGoalkeeperId(""); }}/> Giocatore diverso con lo stesso cognome</label>
          </> : <p className="text-xs">Cognome non presente: verrÃ  registrato come portiere provvisorio.</p>)}
          {goalkeeperChoice === "new" && <input value={goalkeeperFirstName}
            onChange={(e) => setGoalkeeperFirstName(e.target.value)} placeholder="Nome del nuovo portiere"
            className="w-full rounded-lg border p-2 text-sm" />}
          <button type="button" className="rounded-lg bg-[#06142E] px-3 py-2 text-xs font-bold text-white"
            onClick={() => {
              if (!goalkeeperSurname.trim()) return;
              if (surnameMatches.length && !goalkeeperChoice) { setError("Scegli se Ã¨ un giocatore giÃ  presente o un omonimo."); return; }
              if (goalkeeperChoice === "existing") {
                if (!goalkeeperId || !surnameMatches.some((p) => p.id === goalkeeperId)) { setError("Seleziona il giocatore presente."); return; }
                setGuestGoalkeeper("");
              } else {
                if (goalkeeperChoice === "new" && !goalkeeperFirstName.trim()) { setError("Indica anche il nome dell'omonimo."); return; }
                setGuestGoalkeeper(newGoalkeeperName); setDraftGoalkeeperId("");
              }
              setDraftSelectedIds(selectedIds); setGoalkeeperWizard(false); setDirty(true); setError("");
            }}>Conferma nuovo portiere</button>
        </div>}
        <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Cerca giocatore per nome o cognome"
          className="mt-2 w-full rounded-lg border p-2 text-sm" />
        <div className="mt-2 max-h-64 space-y-1 overflow-auto">
          {visibleRoster.map((player) => <label key={player.id} className="flex items-center gap-2 rounded-lg bg-[#06142E]/5 p-2 text-sm">
            <input type="checkbox" checked={selectedIds.includes(player.id)} disabled={busy || !!identityPrompt} onChange={() => toggle(player.id)} />
            {player.name}
          </label>)}
          {approvedGuests.filter((guest) => asString(guest.name).toLocaleLowerCase("it").includes(search.trim().toLocaleLowerCase("it")))
            .map((guest) => <div key={asString(guest.id)} className="flex items-center gap-2 rounded-lg bg-green-50 p-2 text-sm">
              <span className="font-bold text-green-700">{"\u2713"}</span>
              <span>{asString(guest.name)}{" \u00B7 "} Presente (provvisorio approvato)</span>
            </div>)}
          {!roster.length && approvedGuests.length === 0 && <p className="text-xs text-amber-700">Nessun giocatore attivo trovato per questa rosa.</p>}
        </div>
        {identityPrompt && !guests.some(item => sideData(item).id === identityPrompt.guestId) &&
          <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs">
            Il giocatore non è più presente nella formazione.
            <button type="button" disabled={busy} onClick={closeIdentityPrompt} className="ml-2 font-bold underline">Chiudi verifica</button>
          </div>}
        {!!guests.length && <div className="mt-3 space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3">
          <p className="text-xs font-black text-amber-900">Giocatori provvisori della partita</p>
          <p className="text-xs text-amber-800">Correggi i dati e scegli se inserire il giocatore nella rosa, approvarlo solo per questa partita o eliminare la voce errata. I nominativi aggiunti dai presidenti restano provvisori finché non vengono inseriti in lista.</p>
          {guests.map((value) => {
            const guest = sideData(value);
            const guestId = asString(guest.id);
            if (!guestId) return null;
            const presidentGuest = isPresidentWebLineupGuest(guestId);
            const temporaryWebChoice = presidentGuest && identityPrompt?.mode === "temporary";
            return <div key={guestId} className="rounded-lg border border-amber-200 bg-white p-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="w-full text-sm font-bold text-[#06142E]">{asString(guest.name) || "Senza nome"}{guestId === goalkeeperId ? " (GK)" : ""}</span>
                {presidentGuest && <span className="text-xs font-bold text-amber-800">Provvisorio · convocazione presidente</span>}
                <button type="button" disabled={busy || dirty || !!identityPrompt || !!editingGuestId}
                  onClick={() => void insertGuestInRoster(guestId)}
                  className="rounded-lg border border-green-700 px-3 py-2 text-xs font-bold text-green-800 disabled:opacity-40">
                  Inserisci in lista
                </button>
                {!approvedGuestIds.includes(guestId) && <button type="button" disabled={busy || dirty || !!identityPrompt || !!editingGuestId}
                  onClick={() => void approveGuest(guestId)}
                  className="rounded-lg bg-green-700 px-3 py-2 text-xs font-bold text-white disabled:opacity-40">
                  Approva per questa partita
                </button>}
                {approvedGuestIds.includes(guestId) && <span className="text-xs font-bold text-green-700">{presidentGuest ? "Provvisorio approvato" : "Approvato"}</span>}
                <button type="button" disabled={busy || dirty || !!identityPrompt} onClick={() => beginGuestEdit(guest)}
                  className="rounded-lg border px-3 py-2 text-xs font-bold disabled:opacity-40">Modifica nominativo</button>
                <button type="button" disabled={busy || dirty || !!identityPrompt} onClick={() => void deleteGuest(guestId)}
                  className="rounded-lg border border-red-300 px-3 py-2 text-xs font-bold text-red-700 disabled:opacity-40">Elimina giocatore</button>
              </div>
              {identityPrompt?.guestId === guestId && identityPrompt.matchId === match.id && identityPrompt.side === side &&
                <div role="group" aria-label="Verifica identità giocatore" className="mt-3 space-y-3 rounded-xl border border-amber-400 bg-amber-50 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-black text-[#06142E]">Verifica identità: {asString(guest.name)}</p>
                    <button type="button" disabled={busy} onClick={() => { closeIdentityPrompt(); setError(""); }}
                      className="rounded-lg border bg-white px-3 py-2 text-xs font-bold">Annulla</button>
                  </div>
                  <p className="text-xs">{identityPrompt.candidates.length > 0 ? "Il nominativo è già presente nella competizione selezionata. Seleziona lo stesso giocatore oppure verifica un nuovo omonimo." : "Nessun omonimo trovato nella competizione selezionata per questo nome e cognome. Verifica i dati prima di confermare."}</p>
                  {!identityPrompt.writesAllowed && <p className="rounded-lg border border-amber-300 bg-white p-2 text-xs text-amber-900">Modalità anteprima: puoi provare la scelta, ma nessuna modifica verrà salvata. La registrazione effettiva richiede un ambiente con scritture abilitate.</p>}
                  {identityPrompt.mode === "temporary" && <p className="text-xs font-bold">{temporaryWebChoice ? "Solo questa partita: nessun nuovo profilo e nessuna iscrizione in rosa. Il tabellino manterrà l’identificativo provvisorio." : "Solo questa partita: nessuna iscrizione in rosa. Il tabellino manterrà l’identificativo temporaneo."}</p>}
                  {identityPrompt.candidates.map(candidate => <div key={candidate.id} className="space-y-2 rounded-lg border bg-white p-3">
                    <div className="flex items-center gap-3">
                      {candidate.photoUrl && /* eslint-disable-next-line @next/next/no-img-element */
                        <img src={candidate.photoUrl} alt="" className="h-12 w-12 rounded-full object-cover" />}
                      <div>
                        <p className="text-sm font-bold">{candidate.lastName} {candidate.firstName}</p>
                        <p className="text-xs">Anno di nascita: {candidate.birthYear ?? "non specificato"} · {candidate.competition || "Competizione non identificata"}</p>
                      </div>
                    </div>
                    <details className="rounded-lg border p-2 text-xs">
                      <summary className="cursor-pointer font-bold">Visualizza storico</summary>
                      {candidate.history.length ? <div className="mt-2 space-y-1">
                        {candidate.history.map((entry, index) => <div key={index} className="border-t py-2">
                          <p className="font-bold">{entry.season || "Stagione non identificata"}</p>
                          <p>{entry.teams.join(" → ")}{entry.teams.length > 0 && entry.status ? " · " : ""}{entry.status}</p>
                          {entry.appearances !== undefined && <p>Presenze: {entry.appearances} · Gol: {entry.goals ?? 0}</p>}
                        </div>)}
                      </div> : <p className="mt-2">Nessuna iscrizione o statistica storica registrata.</p>}
                    </details>
                    <button type="button" disabled={busy || dirty || !candidate.selectable}
                      onClick={() => void (identityPrompt.mode === "temporary" ? approveGuest : insertGuestInRoster)(guestId, {kind: "existing", playerId: candidate.id})}
                      className="rounded-lg bg-green-700 px-3 py-2 text-xs font-bold text-white disabled:opacity-40">Seleziona giocatore</button>
                  </div>)}
                  {identityPrompt.candidates.length === 0 ? <button type="button" disabled={busy || dirty}
                    onClick={() => void (identityPrompt.mode === "temporary" ? approveGuest : insertGuestInRoster)(guestId, undefined, true)}
                    className="w-full rounded-lg bg-green-700 px-3 py-2 text-sm font-bold text-white disabled:opacity-40">{identityPrompt.mode === "temporary" ? "Conferma approvazione per questa partita" : "Conferma inserimento nuovo giocatore"}</button> : !registerNewIdentity ? <button type="button" disabled={busy} onClick={() => {setRegisterNewIdentity(true); setError("");}}
                    className="w-full rounded-lg border border-[#06142E] bg-white px-3 py-2 text-sm font-bold">{temporaryWebChoice ? "Conferma omonimo provvisorio" : "Registra nuovo giocatore"}</button> :
                    <div className="space-y-2 rounded-lg border bg-white p-3">
                      <p className="text-xs font-bold">{temporaryWebChoice ? "Omonimo provvisorio per questa partita" : "Nuovo profilo indipendente"}</p>
                      <label className="block text-xs font-bold">Anno di nascita (obbligatorio)
                        <input type="number" min="1900" max={currentYear} step="1" value={newIdentityYear}
                          onChange={event => setNewIdentityYear(event.target.value)} disabled={busy} className="mt-1 w-full rounded-lg border p-2 text-sm" />
                      </label>
                      <p className="text-xs">Gli omonimi già registrati rimangono invariati, anche se non hanno un anno di nascita.</p>
                      <button type="button" disabled={busy || dirty || !/^\d{4}$/.test(newIdentityYear) || Number(newIdentityYear) < 1900 || Number(newIdentityYear) > currentYear}
                        onClick={() => void (identityPrompt.mode === "temporary" ? approveGuest : insertGuestInRoster)(guestId, {kind: "new", birthYear: Number(newIdentityYear)})}
                        className="rounded-lg bg-[#06142E] px-3 py-2 text-xs font-bold text-white disabled:opacity-40">{temporaryWebChoice ? "Approva solo per questa partita" : "Conferma nuovo giocatore"}</button>
                    </div>}
                  {identityPrompt.previewChoice && <p role="status" className="rounded-lg border bg-white p-2 text-xs font-bold">Scelta di prova: {identityPrompt.previewChoice}. Non salvata; i vincoli di iscrizione saranno verificati al salvataggio effettivo.</p>}
                  {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
                </div>}
              {editingGuestId === guestId && <div className="mt-3 space-y-2">
                <label className="block text-xs font-bold">Cognome
                  <input value={guestLastName} onChange={(event) => setGuestLastName(event.target.value)}
                    placeholder="Es. Pagano" className="mt-1 w-full rounded-lg border p-2 text-sm" />
                </label>
                <label className="block text-xs font-bold">Nome (obbligatorio)
                  <input value={guestFirstName} onChange={(event) => setGuestFirstName(event.target.value)}
                    placeholder="Es. Michele" className="mt-1 w-full rounded-lg border p-2 text-sm" />
                </label>
                <label className="block text-xs font-bold">Anno di nascita
                  <input type="number" min="1900" max="2100" value={guestBirthYear}
                    onChange={(event) => setGuestBirthYear(event.target.value)}
                    className="mt-1 w-full rounded-lg border p-2 text-sm" />
                </label>
                <label className="block text-xs font-bold">Ruolo
                  <select value={guestRole} onChange={event => setGuestRole(event.target.value)}
                    className="mt-1 w-full rounded-lg border p-2 text-sm">
                    <option value="">Seleziona ruolo</option>
                    <option value="Portiere">Portiere</option>
                    <option value="Difensore">Difensore</option>
                    <option value="Attaccante">Attaccante</option>
                  </select>
                </label>
                <label className="block text-xs font-bold">Numero di maglia
                  <input type="number" min="1" max="99" value={guestShirtNumber}
                    onChange={event => setGuestShirtNumber(event.target.value)}
                    className="mt-1 w-full rounded-lg border p-2 text-sm" />
                </label>
                <div className="flex gap-2">
                  <button type="button" disabled={busy} onClick={() => setEditingGuestId("")}
                    className="rounded-lg border px-3 py-2 text-xs font-bold">Annulla</button>
                  <button type="button" disabled={busy || !guestLastName.trim() || !guestFirstName.trim() || !guestRole} onClick={() => void saveGuestName()}
                    className="rounded-lg bg-[#06142E] px-3 py-2 text-xs font-bold text-white disabled:opacity-40">
                    {busy ? "Salvataggio..." : "Salva dati"}
                  </button>
                </div>
              </div>}
            </div>;
          })}
        </div>}
        {error && (!identityPrompt || !guests.some(item => sideData(item).id === identityPrompt.guestId)) && <p role="alert" className="mt-2 text-xs text-red-700">{error}</p>}
        {success && <p className="mt-2 text-xs text-green-700">{success}</p>}
        <div className="mt-4 flex gap-2">
          <button type="button" onClick={resetToSaved} disabled={busy || !dirty} className="rounded-lg border px-3 py-2 text-xs font-bold disabled:opacity-40">Annulla</button>
          <button type="button" onClick={() => void save()} disabled={busy || !dirty || !roster.length}
            className="rounded-lg bg-[#06142E] px-3 py-2 text-xs font-black text-white disabled:opacity-40">
            {busy ? "Salvataggio..." : "Salva formazione"}
          </button>
        </div>
      </>}
    </section>
  );
}
