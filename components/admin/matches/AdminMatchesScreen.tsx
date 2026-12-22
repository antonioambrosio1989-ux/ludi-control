"use client";

import Link from "next/link";

import {
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import AppShell from "@/components/ui/AppShell";
import TeamLogo from "@/components/common/TeamLogo";
import PlayerPhotoUploader from "@/components/admin/players/PlayerPhotoUploader";
import QuickAssistMatchAction from "@/components/admin/matches/QuickAssistMatchAction";
import QuickAssistSessionAction, { makeQuickAssistSessionItem } from "@/components/admin/matches/QuickAssistSessionAction";
import {
  FirebaseMatchReportRepository,
  type CloudMatchReport,
} from "@/src/services/match/FirebaseMatchReportRepository";

import { MATCH_TIMES } from "@/src/constants/matchTimes";

import {
  useSeasonTeams,
} from "@/src/hooks/useSeasonTeams";

import { useMatches } from "@/src/hooks/useMatches";

import {
  useCompetition,
} from "@/src/contexts/CompetitionContext";

import { useTeams } from "@/src/hooks/useTeams";

import { FirebaseMatchRepository } from "@/src/services/match/FirebaseMatchRepository";

import {
  FirebaseMatchLifecycleService,
} from "@/src/services/match/FirebaseMatchLifecycleService";

import { getCalendarMatchweek, hasCalendarOverride } from "@/src/services/calendar/CalendarPlacement";
import { requiresProtectedCalendar, isRoutinePending, formatCalendarRoutineError } from "@/src/services/calendar/CalendarRoutineOperations";
import { displayMatchPair } from "@/src/services/match/MatchDisplayOrientation";
import type { Match } from "@/src/types/Match";
import { auth } from "@/src/lib/firebase";
import { MANUAL_BYE_TEAM_ID, manualByeDocumentId } from "@/src/services/calendar/LudiManualBye";

async function requestManualBye(action: "createManualBye" | "removeManualBye", seasonId: string, matchweek: number, teamId: string) {
  const token = await auth.currentUser?.getIdToken();
  if (!token) throw new Error("Accesso amministratore richiesto.");
  const response = await fetch("/api/admin/calendar-bye-matchweek", {
    method: "POST", cache: "no-store",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action, seasonId, matchweek, teamId }),
  });
  const result: { ok?: boolean; error?: string } = await response.json();
  if (!response.ok || result.ok !== true) throw new Error(result.error || "Operazione sul riposo non riuscita.");
}

function isManualByeRecord(match: Match) {
  return String(match.awayTeamId) === MANUAL_BYE_TEAM_ID && match.status === "cancelled" &&
    match.id === manualByeDocumentId(match.seasonId, match.matchweek);
}

type AdminMatchDisplayStatus =
  | "completed"
  | "live"
  | "finished"
  | "walkover"
  | "postponed"
  | "cancelled"
  | "waiting"
  | "scheduled";

function formatItalianDate(
  value?: string,
): string {
  if (!value) {
    return "Data da definire";
  }

  const parts =
    value.split("-");

  if (parts.length !== 3) {
    return value;
  }

  const [
    year,
    month,
    day,
  ] = parts;

  return `${day}/${month}/${year}`;
}

function getTodayDateString(): string {
  const now =
    new Date();

  const year =
    now.getFullYear();

  const month =
    String(
      now.getMonth() + 1,
    ).padStart(
      2,
      "0",
    );

  const day =
    String(
      now.getDate(),
    ).padStart(
      2,
      "0",
    );

  return `${year}-${month}-${day}`;
}

function getAdminMatchDisplayStatus(
  match: Match,
): AdminMatchDisplayStatus {
  const normalizedStatus =
    String(
      match.status ?? "",
    ).toLowerCase();

    if (
  normalizedStatus ===
  "postponed"
) {
  return "postponed";
}

if (
  normalizedStatus ===
  "cancelled"
) {
  return "cancelled";
}

  if (
    normalizedStatus ===
    "live"
  ) {
    return "live";
  }

  if (
    normalizedStatus ===
    "finished"
  ) {
    return "finished";
  }

  if (normalizedStatus === "walkover") {
    return "walkover";
  }

  if (
    normalizedStatus === "played" ||
    normalizedStatus === "completed"
  ) {
    return "completed";
  }

  const today =
    getTodayDateString();

  if (
    match.date &&
    match.date > today
  ) {
    return "scheduled";
  }

  return "waiting";
}

function getAdminMatchStatusStyle(
  status:
    AdminMatchDisplayStatus,
): {
  label: string;
  className: string;
} {
  switch (status) {
    case "completed":
      return {
        label:
          "Completato",

        className:
          "border border-green-200 bg-green-50 text-green-700",
      };

    case "walkover":
      return {
        label: "Tavolino",
        className: "border border-amber-200 bg-amber-50 text-amber-700",
      };

    case "live":
      return {
        label:
          "Live",

        className:
          "border border-red-200 bg-red-50 text-red-600",
      };

    case "finished":
      return {
        label:
          "Tabellino in elaborazione",

        className:
          "border border-slate-200 bg-slate-100 text-slate-600",
      };

      case "postponed":
  return {
    label:
      "Rinviata",

    className:
      "border border-slate-200 bg-slate-100 text-slate-600",
  };

    case "cancelled":
  return {
    label:
      "Annullata",

    className:
      "border border-slate-300 bg-slate-100 text-slate-500",
  };

    case "waiting":
      return {
        label:
          "In attesa",

        className:
          "border border-orange-200 bg-orange-50 text-orange-700",
      };

    case "scheduled":
    default:
      return {
        label:
          "Da giocare",

        className:
          "border border-red-200 bg-red-50 text-red-600",
      };
  }
}

export default function AdminMatchesScreen() {
  const {
  currentSeason,

  isLoading:
    competitionLoading,

  error:
    competitionError,
} =
  useCompetition();

const currentSeasonId =
  currentSeason?.id;

  /*
   * Mantiene persistito lo start automatico del LIVE quando
   * un Admin ha aperto la gestione partite.
   *
   * Il resolver pubblico del Matchday resta comunque autonomo
   * per la visualizzazione temporale; questa sync serve a rendere
   * subito disponibile il manager punteggio in Firestore.
   */
  useEffect(() => {
    if (
      !currentSeasonId
    ) {
      return;
    }

    let active =
      true;

    async function syncLive() {
      try {
        await FirebaseMatchLifecycleService.syncAutomaticLiveState({
          seasonId:
            currentSeasonId!,
        });
      } catch (
        currentError
      ) {
        if (
          active
        ) {
          console.error(
            "Errore sincronizzazione lifecycle LIVE:",
            currentError,
          );
        }
      }
    }

    void syncLive();

    const intervalId =
      window.setInterval(
        () => {
          void syncLive();
        },
        60_000,
      );

    return () => {
      active =
        false;

      window.clearInterval(
        intervalId,
      );
    };
  }, [
    currentSeasonId,
  ]);

  const {
    teams,
    isLoading:
      teamsLoading,
    error:
      teamsError,
  } = useTeams();

  const {
  entries:
    seasonTeams,

  isLoading:
    seasonTeamsLoading,

  error:
    seasonTeamsError,
} =
  useSeasonTeams(
    currentSeasonId,
  );

  const registeredTeamIds =
  useMemo(() => {
    return new Set(
      seasonTeams.map(
        (
          entry,
        ) =>
          String(
            entry.teamId,
          ),
      ),
    );
  }, [
    seasonTeams,
  ]);

const seasonTeamOptions =
  useMemo(() => {
    return teams.filter(
      (
        team,
      ) =>
        registeredTeamIds.has(
          String(
            team.id,
          ),
        ),
    );
  }, [
    teams,
    registeredTeamIds,
  ]);

  const {
    matches,
    isLoading:
      matchesLoading,
    error:
      matchesError,
  } = useMatches(
  currentSeasonId,
);

  const hasReorganizedCalendar = matches.some(requiresProtectedCalendar);
  const [publishedSnapshot, setPublishedSnapshot] = useState<{
    seasonId: string;
    reports: CloudMatchReport[];
  } | null>(null);
  const [photoUploadTarget, setPhotoUploadTarget] = useState<{ matchId: string; playerId: string; version: number } | null>(null);
  const [savingPhotoMatchId, setSavingPhotoMatchId] = useState<string | null>(null);
  const [photoUploadError, setPhotoUploadError] = useState<string | null>(null);

  const publishedReportsByMatchId = useMemo(
    () => new Map(
      (publishedSnapshot?.seasonId === currentSeasonId
        ? (publishedSnapshot?.reports ?? [])
        : []).map((report) => [report.matchId, report]),
    ),
    [publishedSnapshot, currentSeasonId],
  );

  async function savePublishedMvpPhoto(target: { matchId: string; playerId: string; version: number }, photoUrl: string) {
    const { matchId, playerId, version } = target;
    setSavingPhotoMatchId(matchId);
    setPhotoUploadError(null);
    try {
      await FirebaseMatchReportRepository.setPublishedMvpPhoto(matchId, photoUrl, playerId, version);
      setPhotoUploadTarget(null);
      setActionSuccess("Foto MVP aggiunta al tabellino pubblicato.");
    } catch (error) {
      setPhotoUploadError(error instanceof Error ? error.message : "Impossibile salvare la foto MVP.");
    } finally {
      setSavingPhotoMatchId(null);
    }
  }

  const [
    selectedMatchweek,
    setSelectedMatchweek,
  ] =
    useState<
      number | "all" | null
    >(null);

  const [
  editStatus,
  setEditStatus,
] =
  useState<
    "scheduled" |
    "postponed" |
    "cancelled"
  >(
    "scheduled",
  );

  const [isPublishingMatchweek, setIsPublishingMatchweek] =
    useState(false);

  const latestMatchweek =
  useMemo(() => {
    if (matches.length === 0) {
      return undefined;
    }

    return Math.max(
      ...matches.map(
        (match) =>
          getCalendarMatchweek(match),
      ),
    );
  }, [matches]);

const effectiveSelectedMatchweek =
  selectedMatchweek ??
  latestMatchweek ??
  "all";

  const [
    deletingMatchId,
    setDeletingMatchId,
  ] =
    useState<
      string | null
    >(null);

  const [
    actionError,
    setActionError,
  ] =
    useState<
      string | null
    >(null);

  const [
    actionSuccess,
    setActionSuccess,
  ] =
    useState<
      string | null
    >(null);

useEffect(() => {
  if (!currentSeasonId) return;

  const seasonMatchIds = new Set(
    matches.map((match) => match.id)
  );

  return FirebaseMatchReportRepository.subscribeAll(
    (reports) => {
      const seasonReports = reports.filter(
        (report) =>
          report.seasonId === currentSeasonId ||
          (!report.seasonId &&
            seasonMatchIds.has(report.matchId))
      );

      setPublishedSnapshot({
        seasonId: currentSeasonId,
        reports: seasonReports,
      });
    },
    (error) => setActionError(error.message)
  );
}, [currentSeasonId, matches]);

  /*
 * ==========================================================
 * NUOVA PARTITA
 * ==========================================================
 */

const [
  isCreatingMatch,
  setIsCreatingMatch,
] =
  useState(false);

const [
  createMatchweek,
  setCreateMatchweek,
] =
  useState("");

const [
  createDate,
  setCreateDate,
] =
  useState("");

const [
  createTime,
  setCreateTime,
] =
  useState(
    "20:30",
  );

const [
  createVenue,
  setCreateVenue,
] =
  useState(
    "Centro Sportivo Ludi",
  );

const [
  createHomeTeamId,
  setCreateHomeTeamId,
] =
  useState("");

const [
  createAwayTeamId,
  setCreateAwayTeamId,
] =
  useState("");
const createIsBye = createAwayTeamId === MANUAL_BYE_TEAM_ID;

const [
  isSavingCreate,
  setIsSavingCreate,
] =
  useState(false);

const createPanelRef =
  useRef<HTMLElement | null>(
    null,
  );

  const [
    editingMatch,
    setEditingMatch,
  ] =
    useState<
      Match | null
    >(null);

  const [
    editMatchweek,
    setEditMatchweek,
  ] =
    useState("");

  const [
    editDate,
    setEditDate,
  ] =
    useState("");

  const [
    editTime,
    setEditTime,
  ] =
    useState("");

  const [
    editVenue,
    setEditVenue,
  ] =
    useState("");

  const [
    editHomeTeamId,
    setEditHomeTeamId,
  ] =
    useState("");

  const [
    editAwayTeamId,
    setEditAwayTeamId,
  ] =
    useState("");

  const [
    isSavingEdit,
    setIsSavingEdit,
  ] =
    useState(false);

  const editPanelRef =
    useRef<HTMLElement | null>(
      null,
    );

  const matchweeks =
    useMemo(() => {
      return Array.from(
        new Set(
          matches.map(
            (match) =>
              getCalendarMatchweek(match),
          ),
        ),
      ).sort(
        (
          first,
          second,
        ) =>
          first - second,
      );
    }, [
      matches,
    ]);

  const filteredMatches =
    useMemo(() => {
      if (
        selectedMatchweek ===
        "all"
      ) {
        return matches;
      }

      return matches.filter(
        (match) =>
          getCalendarMatchweek(match) ===
          effectiveSelectedMatchweek,
      );
    }, [
      matches,
      effectiveSelectedMatchweek,
      selectedMatchweek,
    ]);

  const teamById =
    useMemo(() => {
      return new Map(
        teams.map(
          (team) => [
            String(
              team.id,
            ),
            team,
          ],
        ),
      );
    }, [
      teams,
    ]);

  const isLoading =
    competitionLoading ||
    teamsLoading ||
    seasonTeamsLoading ||
    matchesLoading;

  const error =
    competitionError ||
    teamsError ||
    seasonTeamsError ||
    matchesError;

  function getTeam(
    match: Match,
    side:
      | "home"
      | "away",
  ) {
    const teamId =
      side === "home"
        ? match.homeTeamId
        : match.awayTeamId;

    return teamById.get(
      String(
        teamId,
      ),
    );
  }

  async function handleDeleteMatch(
    match: Match,
  ) {
    if (hasReorganizedCalendar) {
      setActionError("Calendario riorganizzato: operazione ordinaria non abilitata. Usare il flusso di riorganizzazione protetto.");
      return;
    }
    if (
      deletingMatchId
    ) {
      return;
    }

    const homeTeam =
      getTeam(
        match,
        "home",
      );

    const awayTeam =
      getTeam(
        match,
        "away",
      );

    const manualBye = isManualByeRecord(match);
    const confirmed = manualBye
      ? window.confirm(`Vuoi eliminare il turno di riposo di ${homeTeam?.name ?? "questa squadra"} dalla Matchweek ${match.matchweek}? La visualizzazione pubblica potrà cambiare.`)
      : window.confirm(
        `Vuoi eliminare definitivamente ${
          homeTeam?.name ??
          "Squadra casa"
        } - ${
          awayTeam?.name ??
          "Squadra ospite"
        }?\n\nQuesta operazione non puÃ² essere annullata.`,
      );

    if (!confirmed) {
      return;
    }

    setDeletingMatchId(
      match.id,
    );

    setActionError(
      null,
    );

    setActionSuccess(
      null,
    );

    try {
      if (manualBye) {
        await requestManualBye("removeManualBye", match.seasonId, match.matchweek, String(match.homeTeamId));
      } else await FirebaseMatchRepository.remove(
        match.id,
        {
          allowPublishedFinalReportOverride:
            getAdminMatchDisplayStatus(
              match,
            ) ===
              "scheduled" ||
            getAdminMatchDisplayStatus(
              match,
            ) ===
              "waiting" ||
            getAdminMatchDisplayStatus(
              match,
            ) ===
              "postponed",
        },
      );

      setActionSuccess(
        manualBye ? "Turno di riposo eliminato correttamente." : "Partita eliminata correttamente.",
      );
    } catch (
      currentError
    ) {
      console.error(
        "Errore eliminazione partita:",
        currentError,
      );

      setActionError(
        currentError instanceof
          Error
          ? currentError.message
          : "Impossibile eliminare la partita.",
      );
    } finally {
      setDeletingMatchId(
        null,
      );
    }
  }

  function canInvertMatch(match: Match) {
    return match.matchType !== "titlePlayoff" && match.status !== "live" &&
      String(match.homeTeamId) !== MANUAL_BYE_TEAM_ID && String(match.awayTeamId) !== MANUAL_BYE_TEAM_ID;
  }

  async function handleInvertMatch() {
    const match = editingMatch;
    if (!match || isSavingEdit || !canInvertMatch(match)) return;
    if (!window.confirm("Invertire la visualizzazione casa/ospite? Risultato, voti e dati sportivi resteranno invariati.")) return;
    setIsSavingEdit(true);
    setActionError(null);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) throw new Error("Accesso amministratore richiesto.");
      const inverted = match.displayInverted !== true;
      const response = await fetch("/api/admin/calendar-reorganization/invert", {
        method: "POST", cache: "no-store", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ matchId: match.id, seasonId: match.seasonId, homeTeamId: String(match.homeTeamId), awayTeamId: String(match.awayTeamId), expectedInverted: !inverted, inverted }),
      });
      const result = await response.json();
      if (!response.ok || result.ok !== true || result.inverted !== inverted) throw new Error(result.error || "Inversione non confermata.");
      setEditingMatch(null);
      setActionSuccess("Visualizzazione incontro invertita. Dati sportivi invariati.");
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Inversione non riuscita.");
    } finally { setIsSavingEdit(false); }
  }

  function openEditMatch(
    match: Match,
  ) {
    if (hasReorganizedCalendar && !isRoutinePending(match) && !canInvertMatch(match)) {
      setActionError("Partita non programmabile: cronologia sportiva protetta.");
      return;
    }
    setIsCreatingMatch(
  false,
);

setEditStatus(
  match.status ===
    "postponed" ||
  match.status ===
    "cancelled"
    ? match.status
    : "scheduled",
);

    setEditingMatch(
      match,
    );

    setEditMatchweek(
      String(hasReorganizedCalendar ? getCalendarMatchweek(match) : match.matchweek),
    );

    setEditDate(
      match.date,
    );

    setEditTime(
      match.time,
    );

    setEditVenue(
      match.venue ||
        "Centro Sportivo Ludi",
    );

    setEditHomeTeamId(
      String(
        match.homeTeamId,
      ),
    );

    setEditAwayTeamId(
      String(
        match.awayTeamId,
      ),
    );

    setActionError(
      null,
    );

    setActionSuccess(
      null,
    );

    window.setTimeout(
      () => {
        editPanelRef.current
          ?.scrollIntoView({
            behavior:
              "smooth",
            block:
              "start",
          });
      },
      0,
    );
  }

  /*
 * ==========================================================
 * CREAZIONE PARTITA
 * ==========================================================
 */

async function handleCreateMatch() {
    if (hasReorganizedCalendar) {
      setActionError("Calendario riorganizzato: operazione ordinaria non abilitata. Usare il flusso di riorganizzazione protetto.");
      return;
    }
  if (
    !currentSeasonId ||
    isSavingCreate
  ) {
    return;
  }

  const normalizedMatchweek =
    Number(
      createMatchweek,
    );

  if (
    !Number.isInteger(
      normalizedMatchweek,
    ) ||
    normalizedMatchweek <
      1
  ) {
    setActionError(
      "Inserisci una matchweek valida.",
    );

    return;
  }

  if (
    !createIsBye && !createDate
  ) {
    setActionError(
      "Inserisci la data della partita.",
    );

    return;
  }

  if (
    !createIsBye && !createTime
  ) {
    setActionError(
      "Inserisci lâ€™orario della partita.",
    );

    return;
  }

  if (
    !createHomeTeamId ||
    !createAwayTeamId
  ) {
    setActionError(
      "Seleziona entrambe le squadre.",
    );

    return;
  }

  if (
    createHomeTeamId ===
    createAwayTeamId
  ) {
    setActionError(
      "Una squadra non puÃ² giocare contro sÃ© stessa.",
    );

    return;
  }

  setIsSavingCreate(
    true,
  );

  setActionError(
    null,
  );

  setActionSuccess(
    null,
  );

  try {
    if (createIsBye) {
      await requestManualBye("createManualBye", currentSeasonId, normalizedMatchweek, createHomeTeamId);
    } else await FirebaseMatchRepository
      .create({
        seasonId:
          currentSeasonId,

        matchType:
          "regularSeason",

        matchweek:
          normalizedMatchweek,

        matchweekId:
          `mw${normalizedMatchweek}`,

        homeTeamId:
          createHomeTeamId,

        awayTeamId:
          createAwayTeamId,

        date:
          createDate,

        time:
          createTime,

        venue:
          createVenue.trim() ||
          "Centro Sportivo Ludi",
      });

    setActionSuccess(
      createIsBye ? "Turno di riposo registrato correttamente." : "Partita creata correttamente.",
    );

    /*
     * Portiamo automaticamente
     * l'admin sulla giornata appena
     * utilizzata.
     */

    setSelectedMatchweek(
      normalizedMatchweek,
    );

    setIsCreatingMatch(
      false,
    );

    setCreateHomeTeamId("");

    setCreateAwayTeamId("");

    setCreateDate("");
  } catch (
    currentError
  ) {
    console.error(
      "Errore creazione partita:",
      currentError,
    );

    setActionError(
      currentError instanceof
        Error
        ? currentError.message
        : "Impossibile creare la partita.",
    );
  } finally {
    setIsSavingCreate(
      false,
    );
  }
}

  async function handleSaveEdit() {
    if (
      !editingMatch ||
      isSavingEdit
    ) {
      return;
    }

    const normalizedMatchweek =
      Number(
        editMatchweek,
      );

    if (
      !Number.isInteger(
        normalizedMatchweek,
      ) ||
      normalizedMatchweek <
        1
    ) {
      setActionError(
        "Inserisci una matchweek valida.",
      );

      return;
    }

    if (
      editStatus !== "postponed" && !editDate
    ) {
      setActionError(
        "Inserisci la data della partita.",
      );

      return;
    }

    if (
      editStatus !== "postponed" && !editTime
    ) {
      setActionError(
        "Inserisci lâ€™orario della partita.",
      );

      return;
    }

    if (
      !editHomeTeamId ||
      !editAwayTeamId
    ) {
      setActionError(
        "Seleziona entrambe le squadre.",
      );

      return;
    }

    if (
      editHomeTeamId ===
      editAwayTeamId
    ) {
      setActionError(
        "Una squadra non puÃ² giocare contro sÃ© stessa.",
      );

      return;
    }

    setIsSavingEdit(
      true,
    );

    setActionError(
      null,
    );

    const editingDisplayStatus =
      getAdminMatchDisplayStatus(
        editingMatch,
      );

    try {
      if (hasReorganizedCalendar) {
        if (editingMatch.seasonId !== currentSeasonId || !isRoutinePending(editingMatch) || normalizedMatchweek !== getCalendarMatchweek(editingMatch) ||
            editHomeTeamId !== String(editingMatch.homeTeamId) || editAwayTeamId !== String(editingMatch.awayTeamId) ||
            (editStatus !== "scheduled" && editStatus !== "postponed")) {
          throw new Error("Nel calendario riorganizzato puoi modificare solo il programma delle gare non disputate. Per gli accoppiamenti usa la riorganizzazione protetta.");
        }
        await FirebaseMatchRepository.updateCalendarSchedule(editingMatch, {
          status: editStatus, date: editDate, time: editTime, venue: editVenue.trim() || "Centro Sportivo Ludi",
        });
      } else await FirebaseMatchRepository.update(
        {
          matchId:
            editingMatch.id,

          matchweek:
            normalizedMatchweek,

          matchweekId:
            `mw${normalizedMatchweek}`,

          date:
            editStatus === "postponed" ? editingMatch.date : editDate,

          time:
            editStatus === "postponed" ? editingMatch.time : editTime,

          venue:
            editVenue.trim() ||
            "Centro Sportivo Ludi",

          homeTeamId:
            editHomeTeamId,

          awayTeamId:
            editAwayTeamId,

          status:
  editStatus,

          published:
            editingMatch.published,
        },
        {
          allowPublishedFinalReportOverride:
            editingDisplayStatus ===
              "scheduled" ||
            editingDisplayStatus ===
              "waiting" ||
            editingDisplayStatus ===
              "postponed",
        },
      );

      setActionSuccess(
        "Partita modificata correttamente.",
      );

      setEditingMatch(
        null,
      );
    } catch (
      currentError
    ) {
      console.error(
        "Errore modifica partita:",
        currentError,
      );

      setActionSuccess(
        null,
      );

      setActionError(
        currentError instanceof
          Error
          ? currentError.message
          : "Impossibile modificare la partita.",
      );
    } finally {
      setIsSavingEdit(
        false,
      );
    }
  }

  const selectedWeekMatches =
    typeof effectiveSelectedMatchweek === "number"
      ? matches.filter((match) => getCalendarMatchweek(match) === effectiveSelectedMatchweek)
      : [];

  const isSelectedWeekPublished =
    selectedWeekMatches.some((match) => String(match.awayTeamId) !== "__ludi_bye__") &&
    selectedWeekMatches.filter((match) => String(match.awayTeamId) !== "__ludi_bye__").every((match) => match.published === true);

  async function handlePublishMatchweek() {
    if (
      !currentSeasonId ||
      typeof effectiveSelectedMatchweek !== "number" ||
      selectedWeekMatches.length === 0 ||
      isSelectedWeekPublished ||
      isPublishingMatchweek
    ) {
      return;
    }

    const week = effectiveSelectedMatchweek;
    const postponedWithoutSlot = hasReorganizedCalendar && selectedWeekMatches.some(match => !match.published &&
      String(match.awayTeamId) !== "__ludi_bye__" && match.status === "postponed" && (!match.date || !match.time));
    const confirmation = `Pubblicare la Matchweek ${week} sul sito pubblico?` +
      (postponedWithoutSlot ? "\nLe gare rinviate senza data o orario verranno pubblicate come rinviate." : "");
    if (!window.confirm(confirmation)) {
      return;
    }

    setIsPublishingMatchweek(true);
    setActionError(null);
    setActionSuccess(null);

    try {
      const count = hasReorganizedCalendar
        ? await FirebaseMatchRepository.publishReorganizedMatchweek(currentSeasonId, week, selectedWeekMatches)
        : await FirebaseMatchRepository.setMatchweekPublished({
            seasonId: currentSeasonId, matchweek: week, published: true,
          });
      setActionSuccess(hasReorganizedCalendar
        ? `Matchweek ${week} pubblicata: ${count} nuove partite visibili; partite già pubblicate invariate.`
        : `Matchweek ${week} pubblicata: ${count} partite visibili sul sito.`);
    } catch (currentError) {
      setActionError(
        currentError instanceof Error
          ? currentError.message
          : "Impossibile pubblicare la giornata.",
      );
    } finally {
      setIsPublishingMatchweek(false);
    }
  }

  // La vittoria a tavolino è una partita conclusa anche se
  // l'esito è salvato soltanto nel match report (anche in bozza).
  const resolveDisplayStatus = (match: Match): AdminMatchDisplayStatus => {
    const report = publishedReportsByMatchId.get(match.id);
    return match.status === "walkover" ||
      report?.data?.status === "walkover"
      ? "walkover"
      : getAdminMatchDisplayStatus(match);
  };

  const completedMatches =
    filteredMatches.filter((match) => {
      const status = resolveDisplayStatus(match);
      return status === "completed" || status === "walkover";
    }).length;

  const liveMatches =
    filteredMatches.filter(
      (match) => resolveDisplayStatus(match) === "live",
    ).length;

  const pendingMatches = filteredMatches.filter((match) => String(match.awayTeamId) !== "__ludi_bye__").length - completedMatches - liveMatches;

  return (
    <AppShell>
      <div className="space-y-6">
      {/* ======================================================
          HEADER
          ====================================================== */}
      <header className="mt-2 flex flex-col gap-4 xl:flex-row xl:items-end xl:justify-between">
        <div>
          <p className="text-[10px] font-black uppercase tracking-[0.2em] text-[#06142E]/35">
            Centro di controllo
          </p>

          <h1 className="mt-1 text-3xl font-black uppercase tracking-[-0.03em] text-[#06142E] sm:text-4xl">
            Partite
          </h1>

          <p className="mt-2 max-w-2xl text-sm font-bold leading-6 text-[#06142E]/45">
            Gestisci programma, stato e tabellini della stagione corrente.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <Link
            href="/admin/calendario"
            className="inline-flex min-h-11 items-center justify-center rounded-[13px] border border-[#06142E]/10 bg-white px-5 text-xs font-black uppercase text-[#06142E]"
          >
            Calendario
          </Link>

          <button
            type="button"
            onClick={() => {
              setEditingMatch(
                null,
              );

              setCreateMatchweek(
                String(
                  effectiveSelectedMatchweek ===
                    "all"
                    ? latestMatchweek ??
                        1
                    : effectiveSelectedMatchweek,
                ),
              );

              setIsCreatingMatch(
                true,
              );
            }}
            className="inline-flex min-h-11 items-center justify-center rounded-[13px] bg-[#06142E] px-5 text-xs font-black uppercase text-white"
          >
            + Nuova partita
          </button>
        </div>
      </header>

      <section className="grid gap-3 sm:grid-cols-3">
        <article className="rounded-[17px] border border-[#06142E]/8 bg-white p-4">
          <p className="text-[9px] font-black uppercase tracking-[0.16em] text-[#06142E]/35">
            Partite visualizzate
          </p>

          <p className="mt-1 text-3xl font-black text-[#06142E]">
            {filteredMatches.length}
          </p>
        </article>

        <article className="rounded-[17px] border border-[#06142E]/8 bg-white p-4">
          <p className="text-[9px] font-black uppercase tracking-[0.16em] text-[#06142E]/35">
            Completate
          </p>

          <p className="mt-1 text-3xl font-black text-[#06142E]">
            {completedMatches}
          </p>
        </article>

        <article className="rounded-[17px] border border-[#06142E]/8 bg-white p-4">
          <p className="text-[9px] font-black uppercase tracking-[0.16em] text-[#06142E]/35">
            Da gestire
          </p>

          <p className="mt-1 text-3xl font-black text-[#06142E]">
            {pendingMatches}
            {liveMatches > 0 ? (
              <span className="ml-2 text-xs font-black uppercase text-red-600">
                {liveMatches} live
              </span>
            ) : null}
          </p>
        </article>
      </section>

      {isCreatingMatch && (
  <section
    ref={
      createPanelRef
    }
    className="ludi-card p-5 sm:p-6"
  >
    <div className="flex items-start justify-between gap-4">
      <div>
        <p className="text-xs font-black uppercase tracking-[0.15em] opacity-45">
          Nuova partita
        </p>

        <h2 className="mt-2 text-2xl font-black uppercase text-[#06142E]">
          {createIsBye ? "Registra turno di riposo" : "Crea partita"}
        </h2>
      </div>

      <button
        type="button"
        disabled={
          isSavingCreate
        }
        onClick={() => {
          setIsCreatingMatch(
            false,
          );
        }}
        className="text-xs font-black uppercase text-[#06142E]/50 disabled:opacity-40"
      >
        Chiudi
      </button>
    </div>

    <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      <label className="block">
        <span className="mb-2 block text-xs font-black uppercase text-[#06142E]/50">
          Matchweek
        </span>

        <input
          type="number"
          min={1}
          value={
            createMatchweek
          }
          onChange={(
            event,
          ) => {
            setCreateMatchweek(
              event.target
                .value,
            );
          }}
          className="ludi-input"
        />
      </label>

      <label className="block">
        <span className="mb-2 block text-xs font-black uppercase text-[#06142E]/50">
          Data
        </span>

        <input
          type="date"
          disabled={createIsBye}
          value={createIsBye ? "" : createDate}
          onChange={(
            event,
          ) => {
            setCreateDate(
              event.target
                .value,
            );
          }}
          className="ludi-input"
        />
      </label>

      <label className="block">
        <span className="mb-2 block text-xs font-black uppercase text-[#06142E]/50">
          Ora
        </span>

        <select
          disabled={createIsBye}
          value={createIsBye ? "" : createTime}
          onChange={(
            event,
          ) => {
            setCreateTime(
              event.target
                .value,
            );
          }}
          className="ludi-input"
        >
          {createIsBye && <option value="">Non previsto</option>}
          {MATCH_TIMES.map(
            (time) => (
              <option
                key={time}
                value={time}
              >
                {time}
              </option>
            ),
          )}
        </select>
      </label>

      <label className="block">
        <span className="mb-2 block text-xs font-black uppercase text-[#06142E]/50">
          Impianto
        </span>

        <input
          type="text"
          disabled={createIsBye}
          value={createIsBye ? "Non previsto" : createVenue}
          onChange={(
            event,
          ) => {
            setCreateVenue(
              event.target
                .value,
            );
          }}
          className="ludi-input"
        />
      </label>

      <label className="block">
        <span className="mb-2 block text-xs font-black uppercase text-[#06142E]/50">
          Casa
        </span>

        <select
          value={
            createHomeTeamId
          }
          onChange={(
            event,
          ) => {
            setCreateHomeTeamId(
              event.target
                .value,
            );
          }}
          className="ludi-input"
        >
          <option value="">
            Seleziona squadra
          </option>

          {seasonTeamOptions.map(
            (
              team,
            ) => (
              <option
                key={
                  team.id
                }
                value={
                  String(
                    team.id,
                  )
                }
              >
                {team.name}
              </option>
            ),
          )}
        </select>
      </label>

      <label className="block">
        <span className="mb-2 block text-xs font-black uppercase text-[#06142E]/50">
          Ospite
        </span>

        <select
          value={
            createAwayTeamId
          }
          onChange={(
            event,
          ) => {
            setCreateAwayTeamId(
              event.target
                .value,
            );
          }}
          className="ludi-input"
        >
          <option value="">
            Seleziona squadra
          </option>
          <option value={MANUAL_BYE_TEAM_ID}>Turno di riposo</option>

          {seasonTeamOptions.map(
            (
              team,
            ) => (
              <option
                key={
                  team.id
                }
                value={
                  String(
                    team.id,
                  )
                }
              >
                {team.name}
              </option>
            ),
          )}
        </select>
      </label>
    </div>

    {createIsBye && <p className="mt-3 text-sm font-bold text-[#06142E]/60">Seleziona la squadra che riposa in Casa. Nessuna data, ora o impianto necessari. Il server verifica le squadre attive e la giornata.</p>}
    <button
      type="button"
      disabled={
        isSavingCreate
      }
      onClick={() => {
        void handleCreateMatch();
      }}
      className="ludi-button-primary mt-5 w-full sm:w-auto sm:min-w-[220px] disabled:cursor-not-allowed disabled:opacity-40"
    >
      {isSavingCreate
        ? "Creazione..."
        : createIsBye ? "Salva turno di riposo" : "Crea partita"}
    </button>
  </section>
)}

      {editingMatch && (
        <section
          ref={
            editPanelRef
          }
          className="ludi-card p-5 sm:p-6"
        >
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="text-xs font-black uppercase tracking-[0.15em] opacity-45">
                Modifica partita
              </p>

              <h2 className="mt-2 text-2xl font-black uppercase text-[#06142E]">
                Aggiorna programma
              </h2>
            </div>

            <label className="block">
  <span className="mb-2 block text-xs font-black uppercase text-[#06142E]/50">
    Stato
  </span>

  <select
    value={
      editStatus
    }
    onChange={(
      event,
    ) => {
      setEditStatus(
        event.target
          .value as
          | "scheduled"
          | "postponed"
          | "cancelled",
      );
    }}
    disabled={hasReorganizedCalendar && !isRoutinePending(editingMatch)}
    className="ludi-input"
  >
    <option value="scheduled">
      Programmata
    </option>

    <option value="postponed">
      Rinviata
    </option>

    <option value="cancelled" disabled={hasReorganizedCalendar}>
      Annullata
    </option>
  </select>
</label>

            <button
              type="button"
              onClick={() => {
                setEditingMatch(
                  null,
                );
              }}
              disabled={
                isSavingEdit
              }
              
              className="text-xs font-black uppercase text-[#06142E]/50"
            >
              Chiudi
            </button>
          </div>

          {editingMatch.displayInverted && <p className="mt-3 text-xs font-bold">Incontro invertito nella visualizzazione; i campi squadra mantengono l’ordine sportivo originale.</p>}
          {hasReorganizedCalendar && <p className="mt-4 text-xs font-bold text-amber-800">Calendario riorganizzato: giornata sportiva {editingMatch.matchweek} preservata. Squadre e collocazione modificabili solo dalla riorganizzazione protetta.</p>}
          <fieldset disabled={hasReorganizedCalendar && !isRoutinePending(editingMatch)} className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            <label className="block">
              <span className="mb-2 block text-xs font-black uppercase text-[#06142E]/50">
                Matchweek
              </span>

              <input
                type="number"
                min={1}
                value={
                  editMatchweek
                }
                disabled={hasReorganizedCalendar}
                onChange={(
                  event,
                ) => {
                  setEditMatchweek(
                    event.target
                      .value,
                  );
                }}
                className="ludi-input"
              />
            </label>

            <label className="block">
              <span className="mb-2 block text-xs font-black uppercase text-[#06142E]/50">
                Data
              </span>

              <input
                type="date"
                disabled={editStatus === "postponed"}
                value={
                  editDate
                }
                onChange={(
                  event,
                ) => {
                  setEditDate(
                    event.target
                      .value,
                  );
                }}
                className="ludi-input"
              />
            </label>

            <label className="block">
              <span className="mb-2 block text-xs font-black uppercase text-[#06142E]/50">
                Ora
              </span>

              <select
                disabled={editStatus === "postponed"}
                value={
                  editTime
                }
                onChange={(
                  event,
                ) => {
                  setEditTime(
                    event.target
                      .value,
                  );
                }}
                className="ludi-input"
              >
                {editTime === "" && <option value="">Seleziona orario</option>}
                {MATCH_TIMES.map(
                  (time) => (
                    <option
                      key={time}
                      value={time}
                    >
                      {time}
                    </option>
                  ),
                )}
              </select>
            </label>

            <label className="block">
              <span className="mb-2 block text-xs font-black uppercase text-[#06142E]/50">
                Impianto
              </span>

              <input
                type="text"
                value={
                  editVenue
                }
                onChange={(
                  event,
                ) => {
                  setEditVenue(
                    event.target
                      .value,
                  );
                }}
                className="ludi-input"
              />
            </label>

            <label className="block">
              <span className="mb-2 block text-xs font-black uppercase text-[#06142E]/50">
                Casa
              </span>

              <select
                value={
                  editHomeTeamId
                }
                onChange={(
                  event,
                ) => {
                  setEditHomeTeamId(
                    event.target
                      .value,
                  );
                }}
                disabled={hasReorganizedCalendar || editingMatch?.matchType === "titlePlayoff"}
                className="ludi-input disabled:cursor-not-allowed disabled:opacity-50"
              >
                <option value="">
                  Seleziona squadra
                </option>

                {seasonTeamOptions.map(
                  (
                    team,
                  ) => (
                    <option
                      key={
                        team.id
                      }
                      value={String(
                        team.id,
                      )}
                    >
                      {
                        team.name
                      }
                    </option>
                  ),
                )}
              </select>
            </label>

            <label className="block">
              <span className="mb-2 block text-xs font-black uppercase text-[#06142E]/50">
                Ospite
              </span>

              <select
                value={
                  editAwayTeamId
                }
                disabled={hasReorganizedCalendar || editingMatch?.matchType === "titlePlayoff"}
                onChange={(
                  event,
                ) => {
                  setEditAwayTeamId(
                    event.target
                      .value,
                  );
                }}
                className="ludi-input"
              >
                <option value="">
                  Seleziona squadra
                </option>

                {seasonTeamOptions.map(
                  (
                    team,
                  ) => (
                    <option
                      key={
                        team.id
                      }
                      value={String(
                        team.id,
                      )}
                    >
                      {
                        team.name
                      }
                    </option>
                  ),
                )}
              </select>
            </label>
          </fieldset>

          <button
            type="button"
            onClick={() => {
              void handleSaveEdit();
            }}
            disabled={
              isSavingEdit || (hasReorganizedCalendar && !isRoutinePending(editingMatch))
            }
            className="ludi-button-primary mt-5 w-full sm:w-auto sm:min-w-[220px] disabled:opacity-40"
          >
            {isSavingEdit
              ? "Salvataggio..."
              : "Salva modifiche"}
          </button>
          {canInvertMatch(editingMatch) && <button type="button" onClick={() => void handleInvertMatch()} disabled={isSavingEdit} className="mt-5 w-full rounded-[12px] border border-[#06142E]/20 px-5 py-3 text-xs font-black uppercase text-[#06142E] sm:ml-3 sm:w-auto disabled:opacity-40">⇄ Inverti incontro</button>}
        </section>
      )}

      <section className="grid gap-3 xl:grid-cols-[minmax(0,1.35fr)_minmax(300px,0.65fr)]">
        {currentSeason ? (
          <article className="rounded-[20px] bg-[var(--competition-primary)] p-5 text-[var(--competition-text)] sm:p-6">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <p className="text-[10px] font-black uppercase tracking-[0.16em] opacity-45">
                  Stagione corrente
                </p>

                <h2 className="mt-2 text-2xl font-black sm:text-3xl">
                  {currentSeason.name}
                </h2>
              </div>

              <p className="text-sm font-black opacity-60">
                {matches.length}{" "}
                {matches.length ===
                1
                  ? "partita"
                  : "partite"}
              </p>
            </div>
          </article>
        ) : (
          <div />
        )}

        <article className="rounded-[20px] border border-[#06142E]/8 bg-white p-5">
          <label className="block">
            <span className="mb-2 block text-[10px] font-black uppercase tracking-[0.15em] text-[#06142E]/40">
              Filtra per matchweek
            </span>

            <select
              value={
                effectiveSelectedMatchweek
              }
              onChange={(
                event,
              ) => {
                const value =
                  event.target
                    .value;

                setSelectedMatchweek(
                  value ===
                  "all"
                    ? "all"
                    : Number(
                        value,
                      ),
                );
              }}
              className="ludi-input"
            >
              <option value="all">
                Tutte le giornate
              </option>

              {matchweeks.map(
                (
                  matchweek,
                ) => (
                  <option
                    key={
                      matchweek
                    }
                    value={
                      matchweek
                    }
                  >
                    Matchweek{" "}
                    {
                      matchweek
                    }
                  </option>
                ),
              )}
            </select>
          </label>
          {typeof effectiveSelectedMatchweek === "number" &&
            selectedWeekMatches.length > 0 && (
              <div className="mt-4 flex flex-wrap items-center gap-3">
                <span className={`text-xs font-black ${
                  isSelectedWeekPublished ? "text-green-700" : "text-amber-700"
                }`}>
                  {isSelectedWeekPublished
                    ? "Giornata pubblicata"
                    : "Giornata non ancora pubblicata"}
                </span>
                {!isSelectedWeekPublished && (
                  <button
                    type="button"
                    disabled={isPublishingMatchweek || isLoading}
                    onClick={() => { void handlePublishMatchweek(); }}
                    className="rounded-[13px] bg-[#06142E] px-4 py-3 text-xs font-black uppercase text-white disabled:opacity-40"
                  >
                    {isPublishingMatchweek
                      ? "Pubblicazione..."
                      : `Pubblica Matchweek ${effectiveSelectedMatchweek}`}
                  </button>
                )}
              </div>
            )}
        </article>
      </section>

      {actionSuccess && (
        <div className="mb-5 min-w-0 max-w-full [overflow-wrap:anywhere] rounded-[16px] border border-green-200 bg-green-50 p-4 text-sm font-bold text-green-700">
          {
            actionSuccess
          }
        </div>
      )}

      {actionError && (
        <div role="alert" className="mb-5 min-w-0 max-w-full [overflow-wrap:anywhere] rounded-[16px] border border-red-200 bg-red-50 p-4 text-sm font-bold text-red-700">
          {formatCalendarRoutineError(actionError, matches, id => teamById.get(id)?.aliasName?.trim() || teamById.get(id)?.name?.trim())}
        </div>
      )}

      {!isLoading && !error && currentSeason?.status === "active" && (
        <QuickAssistSessionAction key={`${currentSeasonId}:${effectiveSelectedMatchweek}`}
          items={filteredMatches.flatMap(match => makeQuickAssistSessionItem(
            match, publishedReportsByMatchId.get(match.id), "regular", currentSeasonId, {
              [String(match.homeTeamId)]: getTeam(match, "home")?.aliasName || getTeam(match, "home")?.name || "Squadra casa",
              [String(match.awayTeamId)]: getTeam(match, "away")?.aliasName || getTeam(match, "away")?.name || "Squadra ospite",
            }, formatItalianDate(match.date)
          ))}/>
      )}
      {isLoading ? (
        <div className="ludi-card p-6 text-center text-sm font-bold text-[#06142E]/50">
          Caricamento partite...
        </div>
      ) : error ? (
        <div className="min-w-0 max-w-full [overflow-wrap:anywhere] rounded-[16px] border border-red-200 bg-red-50 p-4 text-sm font-bold text-red-700">
          {error}
        </div>
      ) : !currentSeason ? (
        <div className="ludi-card p-6 text-center">
          <p className="text-lg font-black text-[#06142E]">
            Nessuna stagione attiva
          </p>

          <p className="mt-2 text-sm font-bold text-[#06142E]/45">
            Attiva una stagione prima di creare il calendario.
          </p>
        </div>
      ) : filteredMatches.length ===
        0 ? (
        <div className="ludi-card p-8 text-center">
          <div className="text-4xl">
            ðŸ“…
          </div>

          <p className="mt-4 text-xl font-black text-[#06142E]">
            Nessuna partita
          </p>

          <p className="mt-2 text-sm font-bold text-[#06142E]/45">
            Crea la prima partita della stagione corrente.
          </p>
        </div>
      ) : (
        <section className="grid min-w-0 gap-4 lg:grid-cols-2 2xl:grid-cols-3">
          {filteredMatches.map(
            (
              match,
            ) => {
              const [homeTeam, awayTeam] = displayMatchPair(match.displayInverted, getTeam(match, "home"), getTeam(match, "away"));

              const publishedReport = publishedReportsByMatchId.get(match.id);
              const displayStatus = resolveDisplayStatus(match);
              const publishedWithoutPhoto =
                publishedReport?.status === "published" &&
                Boolean(publishedReport.data.mvpPlayerId) &&
                !publishedReport.data.mvpPhotoUrl;

              const technicalBye = String(match.awayTeamId) === MANUAL_BYE_TEAM_ID;
              const statusStyle = technicalBye
                ? { label: "Riposo", className: "border border-amber-200 bg-amber-50 text-amber-700" }
                : getAdminMatchStatusStyle(displayStatus);

              return (
                <article
                  key={
                    match.id
                  }
                  className="ludi-card flex h-full min-w-0 flex-col p-5"
                >
                  <div className="mb-4 flex items-start justify-between gap-3">
                    <div>
                      <p className="text-xs font-black uppercase tracking-[0.12em] text-[#06142E]/40">
                        Matchweek{" "}
                        {
                          getCalendarMatchweek(match)
                        }
                        {hasCalendarOverride(match) && <span className="ml-2 normal-case tracking-normal">(sportiva: {match.matchweek})</span>}
                      </p>

                      <p className="mt-1 text-sm font-bold text-[#06142E]/55">
                        {technicalBye ? "Turno di riposo (nessuno slot)" : `${formatItalianDate(match.date)}${match.time ? ` · ${match.time}` : ""}`}
                      </p>
                    </div>

                    <span
                      className={`shrink-0 rounded-full px-3 py-2 text-[10px] font-black uppercase tracking-[0.08em] ${statusStyle.className}`}
                    >
                      {
                        statusStyle.label
                      }
                    </span>
                  </div>

                  <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-4">
                    <div className="min-w-0 text-center">
                      <div className="mx-auto flex w-fit justify-center">
                        <TeamLogo
                          logoUrl={
                            homeTeam
                              ?.logoUrl
                          }
                          teamName={
                            homeTeam
                              ?.name
                          }
                          size={
                            56
                          }
                        />
                      </div>

                      <p className="mt-3 truncate text-sm font-black uppercase text-[#06142E]">
  {homeTeam?.aliasName ||
    homeTeam?.name ||
    "Squadra casa"}
</p>
                    </div>

                    <div className="text-center">
                      <p className="text-xs font-black uppercase text-[#06142E]/35">
                        VS
                      </p>
                    </div>

                    <div className="min-w-0 text-center">
                      <div className="mx-auto flex w-fit justify-center">
                        <TeamLogo
                          logoUrl={
                            awayTeam
                              ?.logoUrl
                          }
                          teamName={awayTeam?.name || (String(match.awayTeamId) === "__ludi_bye__" ? "RIPOSO" : undefined)}
                          size={
                            56
                          }
                        />
                      </div>

                      <p className="mt-3 truncate text-sm font-black uppercase text-[#06142E]">
  {awayTeam?.aliasName || awayTeam?.name || (String(match.awayTeamId) === "__ludi_bye__" ? "RIPOSO" : "Squadra ospite")}
</p>
                    </div>
                  </div>

                  <div className="mt-auto grid grid-cols-3 gap-2 pt-5">
                    {String(match.awayTeamId) === "__ludi_bye__" ? (<div className="flex min-h-11 items-center justify-center rounded-[12px] bg-amber-50 text-xs font-black uppercase text-amber-800">RIPOSO</div>) : (<button type="button" onClick={() => { openEditMatch(match); }} disabled={hasReorganizedCalendar && !isRoutinePending(match) && !canInvertMatch(match)} className="min-h-11 rounded-[12px] border border-[#06142E]/10 text-xs font-black uppercase text-[#06142E] disabled:cursor-not-allowed disabled:opacity-40">Modifica</button>)}

                    {technicalBye || match.status ===
                    "cancelled" ? (
                      <div className="flex min-h-11 cursor-not-allowed items-center justify-center rounded-[12px] bg-[#06142E]/10 text-xs font-black uppercase text-[#06142E]/30">
                        Tabellino
                      </div>
                    ) : (
                      <Link
                        href={`/admin/partite/${match.id}`}
                        className="flex min-h-11 items-center justify-center rounded-[12px] bg-[#06142E] text-xs font-black uppercase text-white"
                      >
                        Tabellino
                      </Link>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        void handleDeleteMatch(
                          match,
                        );
                      }}
                      disabled={
  hasReorganizedCalendar || deletingMatchId !==
    null ||
  (!isManualByeRecord(match) &&
    displayStatus !==
      "scheduled" &&
    displayStatus !==
      "waiting" &&
    displayStatus !==
      "postponed"
  )
}
                      className="min-h-11 rounded-[12px] border border-red-200 text-xs font-black uppercase text-red-600 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {deletingMatchId ===
                      match.id
                        ? "Eliminazione..."
                        : "Elimina"}
                    </button>
                  </div>

                  <QuickAssistMatchAction
                    phase="regular"
                    match={match}
                    report={publishedReport}
                    activeSeasonId={currentSeason?.status === "active" ? currentSeasonId : undefined}
                    teamNames={{
                      [String(match.homeTeamId)]: getTeam(match, "home")?.aliasName || getTeam(match, "home")?.name || "Squadra casa",
                      [String(match.awayTeamId)]: getTeam(match, "away")?.aliasName || getTeam(match, "away")?.name || "Squadra ospite",
                    }}
                  />

                  {publishedWithoutPhoto && (
                    <div className="mt-3 rounded-[12px] border border-amber-200 bg-amber-50 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs font-bold text-amber-900">
                          Tabellino pubblicato senza foto
                        </p>
                        <button
                          type="button"
                          disabled={savingPhotoMatchId === match.id}
                          onClick={() => {
                            setPhotoUploadError(null);
                            if (photoUploadTarget?.matchId === match.id) {
                              setPhotoUploadTarget(null);
                            } else if (publishedReport?.data.mvpPlayerId) {
                              setPhotoUploadTarget({ matchId: match.id, playerId: publishedReport.data.mvpPlayerId, version: Number(publishedReport.version ?? 0) });
                            }
                          }}
                          className="rounded-lg bg-[#06142E] px-3 py-2 text-xs font-black uppercase text-white disabled:opacity-50"
                        >
                          Carica foto
                        </button>
                      </div>
                      {photoUploadTarget?.matchId === match.id && (
                        <div className="mt-3 rounded-lg bg-white p-3">
                          <PlayerPhotoUploader
                            playerName="MVP della partita"
                            label="Foto MVP"
                            enableEditor
                            value={undefined}
                            onChange={(url) => { void savePublishedMvpPhoto(photoUploadTarget, url); }}
                            onRemove={() => undefined}
                          />
                          {savingPhotoMatchId === match.id && (
                            <p className="mt-2 text-xs font-bold">Salvataggio foto nel tabellino...</p>
                          )}
                          {photoUploadError && (
                            <p role="alert" className="mt-2 text-xs font-bold text-red-600">{photoUploadError}</p>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </article>
              );
            },
          )}
        </section>
      )}
      </div>
    </AppShell>
  );
}

