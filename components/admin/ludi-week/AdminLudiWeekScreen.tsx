"use client";

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import AppShell from "@/components/ui/AppShell";
import { awardMatchesForWeek, awardMatchIds, awardsAssigned } from "@/src/services/calendar/CalendarAwardMembership";
import { parseLudiWeekDateRange, readLudiWeekDateScope, resolveLudiWeekDateMatches, type LudiWeekDateRange } from "@/src/services/calendar/LudiWeekDateRange";
import { getCalendarMatchweek } from "@/src/services/calendar/CalendarPlacement";
import type { MatchweekAwardsPublication } from "@/src/types/MatchweekAwardsPublication";
import GoalOfTheWeekEditor from "./GoalOfTheWeekEditor";
import { goalOfTheWeekScorerIds } from "@/src/services/matchweek/GoalOfTheWeek";
import type { GoalOfTheWeekSelection } from "@/src/types/MatchweekAwardsPublication";
import LudiWeekImageUploader from "@/components/admin/ludi-week/LudiWeekImageUploader";

import { MatchweekDataBuilder } from "@/src/application/matchweek-data/MatchweekDataBuilder";

import {
  buildCompletedMatchweeks,
} from "@/src/application/ludi-week/buildCompletedMatchweeks";

import {
  MatchweekAwardsEngine,
  type MatchweekAwardCandidate,
} from "@/src/application/matchweek-awards/MatchweekAwardsEngine";

import { FirebaseMatchweekAwardsRepository } from "@/src/services/matchweek/FirebaseMatchweekAwardsRepository";

import type {
  MatchweekAwardsLineup,
  MatchweekAwardsPlayerSnapshot,
  MatchweekAwardsStatus,
} from "@/src/types/MatchweekAwardsPublication";

import {
  useCompetition,
} from "@/src/contexts/CompetitionContext";

import { useInstagramFeaturePost } from "@/src/hooks/useInstagramFeaturePost";
import type { InstagramPost } from "@/app/api/instagram/route";
import { usePlayers } from "@/src/hooks/usePlayers";
import { useSeasonPlayers } from "@/src/hooks/useSeasonPlayers";
import { useStandings } from "@/src/hooks/useStandings";
import { useTeams } from "@/src/hooks/useTeams";

/*
 * Top Five e Player of the Week diventano dati definitivi e pubblici
 * nel momento in cui l'Admin li conferma. La Matchweek Hub viene resa
 * visibile solo con la pubblicazione finale. Il Goal of the Week resta
 * indipendente e viene recuperato da Instagram quando disponibile.
 */

export default function MatchweekAdmin() {
  const {
    currentSeason,
    selectedCompetition,

    isLoading:
      competitionLoading,

    error:
      competitionError,
  } =
    useCompetition();

  const currentSeasonId =
    currentSeason?.id;

  const isLudiWeekEnabled =
    selectedCompetition
      ?.features
      .ludiWeek ===
    true;

  const {
    teams,

    isLoading:
      teamsLoading,

    error:
      teamsError,
  } =
    useTeams();

  const {
    players,

    isLoading:
      playersLoading,

    error:
      playersError,
  } =
    usePlayers(
      currentSeason?.competitionId ??
        "__no-competition__",
    );

  const {
    seasonPlayers,

    isLoading:
      seasonPlayersLoading,

    error:
      seasonPlayersError,
  } =
    useSeasonPlayers(
      currentSeasonId,
    );

  const {
    matches,
    reports,

    isLoading:
      standingsLoading,

    error:
      standingsError,
  } =
    useStandings(
      currentSeasonId,
      currentSeason
        ?.competitionId,
    );

  /*
   * ==========================================================
   * STATE
   * ==========================================================
   */

  const [
    selectedMatchweek,
    setSelectedMatchweek,
  ] =
    useState<
      number | null
    >(
      null,
    );

  const [
    publicationStatus,
    setPublicationStatus,
  ] =
    useState<
      MatchweekAwardsStatus | null
    >(
      null,
    );

  const [
    isLoadingPublication,
    setIsLoadingPublication,
  ] =
    useState(
      false,
    );

  const [
    isPublishing,
    setIsPublishing,
  ] =
    useState(
      false,
    );

  const [
    publicationMessage,
    setPublicationMessage,
  ] =
    useState<
      string | null
    >(
      null,
    );

  const [
    confirmedMvpPlayerId,
    setConfirmedMvpPlayerId,
  ] =
    useState("");

  const [
    confirmedGoalkeeperPlayerId,
    setConfirmedGoalkeeperPlayerId,
  ] =
    useState("");

  const [
    confirmedOutfieldPlayerIds,
    setConfirmedOutfieldPlayerIds,
  ] =
    useState<string[]>([]);

  const [savedGotw, setSavedGotw] = useState<GoalOfTheWeekSelection | null>(null);
  const [topFiveConfirmed, setTopFiveConfirmed] = useState(false);
  const [isSavingTopFive, setIsSavingTopFive] = useState(false);
  const [playerOfTheWeekConfirmed, setPlayerOfTheWeekConfirmed] = useState(false);
  const [isSavingPlayerOfTheWeek, setIsSavingPlayerOfTheWeek] = useState(false);
  const [topFiveImage, setTopFiveImage] = useState<{url:string;key:string}|null>(null);
  const [playerOfTheWeekImage, setPlayerOfTheWeekImage] = useState<{url:string;key:string}|null>(null);

  /*
   * ==========================================================
   * MATCHWEEK COMPLETE
   * ==========================================================
   */

  const [awardPublications, setAwardPublications] = useState<{ seasonId: string; rows: MatchweekAwardsPublication[] }>();
  useEffect(() => {
    if (!currentSeasonId) return;
    return FirebaseMatchweekAwardsRepository.subscribePublishedBySeason(currentSeasonId,
      rows => setAwardPublications({ seasonId: currentSeasonId, rows }));
  }, [currentSeasonId]);
  const publishedAwardRows = useMemo(() => awardPublications?.seasonId === currentSeasonId ? awardPublications?.rows ?? [] : [], [awardPublications, currentSeasonId]);
  const completedMatchweeks =
    useMemo(() => {
      return [...new Set([
        ...buildCompletedMatchweeks({ matches: matches.map(match => ({ ...match, matchweek: getCalendarMatchweek(match) })), reports }),
        ...publishedAwardRows.filter(awardsAssigned).map(row => row.matchweek),
      ])].sort((a,b) => a-b);
    }, [
      matches,
      reports,
      publishedAwardRows,
    ]);

  // An extraordinary publication can also target an incomplete sporting week.
  // Keep the existing latest-completed default; all other choices are explicit.
  const availableMatchweeks = useMemo(() => [...new Set([
    ...completedMatchweeks,
    ...matches.filter(match => !match.matchType || match.matchType === "regularSeason")
      .map(match => getCalendarMatchweek(match)).filter(week => Number.isSafeInteger(week) && week > 0),
  ])].sort((a,b) => a-b), [matches, completedMatchweeks]);

  const effectiveMatchweek =
    selectedMatchweek !==
      null &&
    availableMatchweeks.includes(
      selectedMatchweek,
    )
      ? selectedMatchweek
      : completedMatchweeks.at(
            -1,
          ) ??
        availableMatchweeks[0] ?? null;

  const [instagramRefreshKey, setInstagramRefreshKey] = useState(0);
  const [loadedSelectionKey, setLoadedSelectionKey] = useState("");
  const [loadedAwardPublication, setLoadedAwardPublication] = useState<{ key: string; publication?: MatchweekAwardsPublication }>();
  const selectionKey = `${currentSeasonId ?? ""}:${effectiveMatchweek ?? ""}`;
  const selectionKeyRef = useRef(selectionKey);
  useEffect(() => { selectionKeyRef.current = selectionKey; }, [selectionKey]);
  const awardPublication = loadedAwardPublication?.key === selectionKey
    ? loadedAwardPublication.publication
    : publishedAwardRows.find(row => row.matchweek === effectiveMatchweek);
  const [periodDraft, setPeriodDraft] = useState<{ key: string; enabled: boolean; from: string; to: string }>();
  const [gotwBusy, setGotwBusy] = useState(false);
  const frozenDateScope = useMemo(() => readLudiWeekDateScope(awardPublication), [awardPublication]);
  const scopeLocked = !!frozenDateScope || awardsAssigned(awardPublication) || awardPublication?.calendarAwardMatchIds !== undefined;
  const scopeBusy = isSavingTopFive || isSavingPlayerOfTheWeek || isPublishing || gotwBusy;
  const currentDraft = periodDraft?.key === selectionKey ? periodDraft : undefined;
  const dateMode = !!frozenDateScope || (!scopeLocked && currentDraft?.enabled === true);
  const from = frozenDateScope?.range.from ?? currentDraft?.from ?? "";
  const to = frozenDateScope?.range.to ?? currentDraft?.to ?? "";
  const dateRange = useMemo((): LudiWeekDateRange | undefined => {
    if (!dateMode) return undefined;
    try { return parseLudiWeekDateRange({ from, to }); } catch { return undefined; }
  }, [dateMode, from, to]);
  const datePlan = useMemo(() => dateRange && currentSeasonId && effectiveMatchweek !== null
    ? resolveLudiWeekDateMatches(matches, reports, currentSeasonId, effectiveMatchweek, dateRange, frozenDateScope?.matchIds)
    : undefined, [matches, reports, currentSeasonId, effectiveMatchweek, dateRange, frozenDateScope]);
  const scopeReady = dateMode ? datePlan?.ready === true : effectiveMatchweek !== null && completedMatchweeks.includes(effectiveMatchweek);
  const awardMatches = useMemo(() => effectiveMatchweek === null ? [] : dateMode
    ? datePlan?.matches ?? []
    : awardMatchesForWeek(matches, effectiveMatchweek, awardPublication), [matches, effectiveMatchweek, awardPublication, dateMode, datePlan]);
  const reviewedAwardMatchIds = awardMatchIds(awardMatches);

  function changePeriod(enabled: boolean, start: string, end: string) {
    if (scopeLocked || scopeBusy || loadedSelectionKey !== selectionKey) return;
    setPeriodDraft({ key: selectionKey, enabled, from: start, to: end });
    setConfirmedGoalkeeperPlayerId("");
    setConfirmedOutfieldPlayerIds([]);
    setConfirmedMvpPlayerId("");
    setPublicationMessage(null);
  }

  async function reloadAwardPublication() {
    if (!currentSeasonId || effectiveMatchweek === null) return;
    try {
      const publication = await FirebaseMatchweekAwardsRepository.getByMatchweek({ seasonId: currentSeasonId, matchweek: effectiveMatchweek });
      if (selectionKeyRef.current === selectionKey) setLoadedAwardPublication({ key: selectionKey, publication });
    } catch {
      if (selectionKeyRef.current === selectionKey) {
        setLoadedSelectionKey("");
        setPublicationMessage("Premio salvato. Ricarica la pagina per verificare il periodo congelato.");
      }
    }
  }

  const goalPost = useInstagramFeaturePost("gotw", effectiveMatchweek, selectedCompetition?.id, instagramRefreshKey);

  /*
   * ==========================================================
   * DATI CENTRALIZZATI DELLA MATCHWEEK
   * ==========================================================
   */

  const matchweekData =
    useMemo(() => {
      if (
        effectiveMatchweek ===
        null
      ) {
        return undefined;
      }

      return MatchweekDataBuilder.build({
        matchweek:
          effectiveMatchweek,

        matches: awardMatches,
        countPerMatch: dateMode,

        reports:
          reports.map(
            (
              report,
            ) => ({
              matchId:
                report.matchId,

              status:
                report.status,

              data:
                report.data,
            }),
          ),

        players,
        teams,
        seasonPlayers,
      });
    }, [
      effectiveMatchweek,
      awardMatches,
      dateMode,
      reports,
      players,
      teams,
      seasonPlayers,
    ]);

  // The lists share a single identity selection, even when an MVP is also ranked by role.
  const manualCandidates = useMemo(() => MatchweekAwardsEngine.manualTopFive({
    players: matchweekData?.players ?? [],
  }), [matchweekData?.players]);
  const mvpCandidates = manualCandidates.all;
  const outfieldCandidates = manualCandidates.all.filter((candidate) => candidate.role !== "Portiere");
  const goalkeeperCandidates = manualCandidates.all.filter((candidate) => candidate.role === "Portiere");

  // Keep the historical metadata of already confirmed publications; new selections
  // never create a suggested lineup or suggested MVP.
  const [legacySuggestions, setLegacySuggestions] = useState<{
    suggestedLineup: MatchweekAwardsLineup;
    suggestedMvpPlayerId?: string;
  }>({ suggestedLineup: { defenderPlayerIds: [], forwardPlayerIds: [], outfieldPlayerIds: [] } });

  const confirmedTopFiveIsComplete = topFiveConfirmed
    ? Boolean(confirmedGoalkeeperPlayerId) && confirmedOutfieldPlayerIds.length === 4 &&
      new Set([confirmedGoalkeeperPlayerId, ...confirmedOutfieldPlayerIds]).size === 5
    : MatchweekAwardsEngine.isManualTopFiveComplete(
      manualCandidates, confirmedGoalkeeperPlayerId, confirmedOutfieldPlayerIds,
    );

  const confirmedTopFivePlayerIds = [
    confirmedGoalkeeperPlayerId,
    ...confirmedOutfieldPlayerIds,
  ].filter(Boolean);

  const missingPublicationRequirements: string[] = [];
  if (!scopeReady) missingPublicationRequirements.push(dateMode ? "Periodo da verificare" : "Matchweek non completa");
  if (isLoadingPublication || loadedSelectionKey !== selectionKey) {
    missingPublicationRequirements.push("Caricamento dello stato della Matchweek in corso");
  }
  if (!topFiveConfirmed) {
    missingPublicationRequirements.push("Conferma definitiva della Top Five");
  }
  if (!playerOfTheWeekConfirmed) {
    missingPublicationRequirements.push("Conferma definitiva del Player of the Week");
  }
  if (!confirmedTopFiveIsComplete) {
    missingPublicationRequirements.push("Top Five completa: un portiere e quattro giocatori diversi");
  }
  if (!confirmedMvpPlayerId || !confirmedTopFivePlayerIds.includes(confirmedMvpPlayerId)) {
    missingPublicationRequirements.push("Player of the Week scelto tra i cinque confermati");
  }
  if (!topFiveImage?.url) {
    missingPublicationRequirements.push("Immagine Top Five da caricare");
  }
  if (!playerOfTheWeekImage?.url) {
    missingPublicationRequirements.push("Immagine Player of the Week da caricare");
  }

  const canPublishSelection =
    scopeReady && !scopeBusy &&
    !isLoadingPublication &&
    loadedSelectionKey === selectionKey &&
    topFiveConfirmed &&
    playerOfTheWeekConfirmed &&
    confirmedTopFiveIsComplete &&
    Boolean(confirmedMvpPlayerId) &&
    confirmedTopFivePlayerIds.includes(confirmedMvpPlayerId) &&
    Boolean(topFiveImage?.url) &&
    Boolean(playerOfTheWeekImage?.url);

  function candidateSnapshot(
    candidate: MatchweekAwardCandidate,
  ): MatchweekAwardsPlayerSnapshot {
    return {
      playerId: candidate.playerId,
      playerName: candidate.playerName,
      teamId: candidate.teamId,
      teamName: candidate.teamName,
      role: candidate.role,
    };
  }

  /*
   * ==========================================================
   * STATO PUBBLICAZIONE
   * ==========================================================
   */

  useEffect(() => {
    let active =
      true;

    if (
      !currentSeasonId ||
      effectiveMatchweek ===
        null
    ) {
      /*
       * Non serve azzerare qui gli state:
       * quando non esiste una matchweek valida la relativa
       * UI non viene renderizzata.
       *
       * Evitiamo così setState sincroni nel corpo dell'effect.
       */
      return;
    }

    const seasonId =
      currentSeasonId;

    const matchweek =
      effectiveMatchweek;

    async function loadPublication() {
      setIsLoadingPublication(
        true,
      );
      setLoadedSelectionKey("");

      setPublicationMessage(
        null,
      );

      try {
        const publication =
          await FirebaseMatchweekAwardsRepository
            .getByMatchweek({
              seasonId,
              matchweek,
            });

        if (
          !active
        ) {
          return;
        }

        setLoadedAwardPublication({ key: selectionKey, publication });
        setSavedGotw(publication?.goalOfTheWeek ?? null);
        setLoadedSelectionKey(selectionKey);
        setPublicationStatus(publication?.ludiWeekPublished ? "published" : null);

        setConfirmedMvpPlayerId(
          publication?.topFiveConfirmed ? publication.confirmedMvpPlayerId ?? "" : "",
        );

        setTopFiveConfirmed(publication?.topFiveConfirmed === true);
        setPlayerOfTheWeekConfirmed(
          publication?.playerOfTheWeekConfirmed === true,
        );
        setTopFiveImage(publication?.topFiveImageUrl ? { url: publication.topFiveImageUrl, key: publication.topFiveImageKey ?? "" } : null);
        setPlayerOfTheWeekImage(publication?.playerOfTheWeekImageUrl ? { url: publication.playerOfTheWeekImageUrl, key: publication.playerOfTheWeekImageKey ?? "" } : null);

        const alreadyConfirmed = publication?.topFiveConfirmed === true;
        setLegacySuggestions(alreadyConfirmed && publication ? {
          suggestedLineup: publication.suggestedLineup,
          suggestedMvpPlayerId: publication.suggestedMvpPlayerId,
        } : { suggestedLineup: { defenderPlayerIds: [], forwardPlayerIds: [], outfieldPlayerIds: [] } });
        setConfirmedGoalkeeperPlayerId(alreadyConfirmed ? publication?.confirmedLineup.goalkeeperPlayerId ?? "" : "");
        const savedOutfieldPlayerIds = publication?.confirmedLineup.outfieldPlayerIds?.length
          ? publication.confirmedLineup.outfieldPlayerIds
          : [
              ...(publication?.confirmedLineup.defenderPlayerIds ?? []),
              ...(publication?.confirmedLineup.forwardPlayerIds ?? []),
            ];
        setConfirmedOutfieldPlayerIds(alreadyConfirmed ? savedOutfieldPlayerIds : []);
      } catch (
        error
      ) {
        if (
          !active
        ) {
          return;
        }

        console.error(
          "Errore caricamento pubblicazione Matchweek Hub:",
          error,
        );

        setPublicationMessage(
          "Impossibile verificare lo stato della pubblicazione.",
        );
      } finally {
        if (
          active
        ) {
          setIsLoadingPublication(
            false,
          );
        }
      }
    }

    void loadPublication();

    return () => {
      active =
        false;
    };
  }, [
    selectionKey,
    currentSeasonId,
    effectiveMatchweek,
  ]);

  /*
   * Recheck all three Instagram posts before committing the editorial
   * winner and selected team in one atomic batch.
   */

  async function confirmTopFive() {
    if (
      !currentSeasonId ||
      effectiveMatchweek === null ||
      !scopeReady || scopeBusy ||
      !confirmedTopFiveIsComplete ||
      isLoadingPublication || loadedSelectionKey !== selectionKey ||
      isSavingTopFive ||
      topFiveConfirmed
    ) {
      return;
    }

    const allCandidates = [
      ...goalkeeperCandidates,
      ...outfieldCandidates,
    ];

    const byId = new Map(
      allCandidates.map((candidate) => [
        candidate.playerId,
        candidate,
      ]),
    );

    const selected = confirmedTopFivePlayerIds
      .map((id) => byId.get(id))
      .filter(
        (candidate): candidate is MatchweekAwardCandidate =>
          Boolean(candidate),
      );

    if (selected.length !== 5) {
      setPublicationMessage(
        "Completa la Top Five prima di confermare.",
      );
      return;
    }

    setIsSavingTopFive(true);
    setPublicationMessage(null);

    try {
      await FirebaseMatchweekAwardsRepository.save({
        seasonId: currentSeasonId,
        matchweek: effectiveMatchweek,
        reviewedAwardMatchIds,
        ...(dateRange ? { reviewedAwardDateRange: dateRange } : {}),
        suggestedMvpPlayerId: legacySuggestions.suggestedMvpPlayerId,
        suggestedLineup: legacySuggestions.suggestedLineup,
        confirmedLineup: {
          goalkeeperPlayerId:
            confirmedGoalkeeperPlayerId,
          outfieldPlayerIds:
            confirmedOutfieldPlayerIds,
          defenderPlayerIds:
            selected
              .filter(
                (candidate) =>
                  candidate.role === "Difensore",
              )
              .map(
                (candidate) =>
                  candidate.playerId,
              ),
          forwardPlayerIds:
            selected
              .filter(
                (candidate) =>
                  candidate.role === "Attaccante",
              )
              .map(
                (candidate) =>
                  candidate.playerId,
              ),
        },
        confirmedTeamOfWeekPlayers:
          selected.map(candidateSnapshot),
        topFiveConfirmed: true,
        playerOfTheWeekConfirmed: false,
        status: "published",
      });

      if (selectionKeyRef.current !== selectionKey) return;
      setTopFiveConfirmed(true);
      await reloadAwardPublication();
      setPlayerOfTheWeekConfirmed(false);
      setConfirmedMvpPlayerId("");
      setPublicationMessage(
        "Top Five confermata definitivamente e resa pubblica. Ora scegli e conferma il Player of the Week tra i cinque selezionati.",
      );
    } catch (error) {
      setPublicationMessage(
        error instanceof Error
          ? error.message
          : "Impossibile confermare la Top Five.",
      );
    } finally {
      setIsSavingTopFive(false);
    }
  }

  async function confirmPlayerOfTheWeek() {
    if (
      !currentSeasonId ||
      effectiveMatchweek === null ||
      !scopeReady || scopeBusy ||
      !topFiveConfirmed ||
      isLoadingPublication || loadedSelectionKey !== selectionKey ||
      playerOfTheWeekConfirmed ||
      !confirmedMvpPlayerId ||
      isSavingPlayerOfTheWeek
    ) {
      return;
    }

    if (
      !confirmedTopFivePlayerIds.includes(
        confirmedMvpPlayerId,
      )
    ) {
      setPublicationMessage(
        "Il Player of the Week deve essere scelto tra i cinque giocatori della Top Five confermata.",
      );
      return;
    }

    const allCandidates = [
      ...goalkeeperCandidates,
      ...outfieldCandidates,
    ];

    const byId = new Map(
      allCandidates.map((candidate) => [
        candidate.playerId,
        candidate,
      ]),
    );

    const selectedTopFive = confirmedTopFivePlayerIds
      .map((id) => byId.get(id))
      .filter(
        (candidate): candidate is MatchweekAwardCandidate =>
          Boolean(candidate),
      );

    const mvpCandidate = byId.get(
      confirmedMvpPlayerId,
    );

    if (
      selectedTopFive.length !== 5 ||
      !mvpCandidate
    ) {
      setPublicationMessage(
        "Impossibile confermare il Player of the Week: i dati della Top Five non sono completi.",
      );
      return;
    }

    setIsSavingPlayerOfTheWeek(true);
    setPublicationMessage(null);

    try {
      await FirebaseMatchweekAwardsRepository.save({
        seasonId: currentSeasonId,
        matchweek: effectiveMatchweek,
        reviewedAwardMatchIds,
        ...(dateRange ? { reviewedAwardDateRange: dateRange } : {}),
        suggestedMvpPlayerId: legacySuggestions.suggestedMvpPlayerId,
        confirmedMvpPlayerId,
        confirmedMvpPlayer:
          candidateSnapshot(mvpCandidate),
        suggestedLineup: legacySuggestions.suggestedLineup,
        confirmedLineup: {
          goalkeeperPlayerId:
            confirmedGoalkeeperPlayerId,
          outfieldPlayerIds:
            confirmedOutfieldPlayerIds,
          defenderPlayerIds:
            selectedTopFive
              .filter(
                (candidate) =>
                  candidate.role === "Difensore",
              )
              .map(
                (candidate) =>
                  candidate.playerId,
              ),
          forwardPlayerIds:
            selectedTopFive
              .filter(
                (candidate) =>
                  candidate.role === "Attaccante",
              )
              .map(
                (candidate) =>
                  candidate.playerId,
              ),
        },
        confirmedTeamOfWeekPlayers:
          selectedTopFive.map(candidateSnapshot),
        topFiveConfirmed: true,
        playerOfTheWeekConfirmed: true,
        status: "published",
      });

      if (selectionKeyRef.current !== selectionKey) return;
      setPlayerOfTheWeekConfirmed(true);
      await reloadAwardPublication();
      setPublicationMessage(
        "Player of the Week confermato definitivamente e reso pubblico. Ora puoi caricare le immagini.",
      );
    } catch (error) {
      setPublicationMessage(
        error instanceof Error
          ? error.message
          : "Impossibile confermare il Player of the Week.",
      );
    } finally {
      setIsSavingPlayerOfTheWeek(false);
    }
  }

  async function publishLudiWeek() {
    if (
      !currentSeasonId ||
      !isLudiWeekEnabled ||
      effectiveMatchweek === null
    ) {
      return;
    }

    if (!canPublishSelection || isPublishing) {
      setPublicationMessage(
        "Conferma definitivamente Top Five e Player of the Week, poi carica entrambe le immagini prima di pubblicare.",
      );
      return;
    }

    if (!confirmedMvpPlayerId) {
      setPublicationMessage(
        "Seleziona il Player of the Week.",
      );
      return;
    }

    if (!confirmedGoalkeeperPlayerId) {
      setPublicationMessage(
        "Seleziona un portiere per il Team of the Week.",
      );
      return;
    }

    if (confirmedOutfieldPlayerIds.length !== 4) {
      setPublicationMessage(
        "Seleziona esattamente 4 giocatori di movimento per il Team of the Week.",
      );
      return;
    }

    const confirmedPlayerIds = [
      confirmedGoalkeeperPlayerId,
      ...confirmedOutfieldPlayerIds,
    ];

    if (new Set(confirmedPlayerIds).size !== 5) {
      setPublicationMessage(
        "Lo stesso giocatore non può comparire più volte nel Team of the Week.",
      );
      return;
    }

    const goalkeeperCandidate =
      goalkeeperCandidates.find(
        (candidate) =>
          candidate.playerId === confirmedGoalkeeperPlayerId,
      );

    if (!goalkeeperCandidate) {
      setPublicationMessage(
        "Il portiere selezionato non è tra i portieri candidati della settimana.",
      );
      return;
    }

    const outfieldById =
      new Map(
        outfieldCandidates.map((candidate) => [
          candidate.playerId,
          candidate,
        ]),
      );

    const selectedOutfield =
      confirmedOutfieldPlayerIds
        .map((playerId) => outfieldById.get(playerId))
        .filter(
          (
            candidate,
          ): candidate is MatchweekAwardCandidate =>
            Boolean(candidate),
        );

    if (selectedOutfield.length !== 4) {
      setPublicationMessage(
        "Uno o più giocatori selezionati non sono tra i candidati della settimana.",
      );
      return;
    }

    const mvpCandidate =
      mvpCandidates.find(
        (candidate) =>
          candidate.playerId === confirmedMvpPlayerId,
      );

    if (!mvpCandidate || !confirmedPlayerIds.includes(confirmedMvpPlayerId)) {
      setPublicationMessage(
        "Il Player of the Week deve essere scelto tra i cinque giocatori della Top Five confermata.",
      );
      return;
    }

    const confirmedDefenderPlayerIds =
      selectedOutfield
        .filter((candidate) => candidate.role === "Difensore")
        .map((candidate) => candidate.playerId);

    const confirmedForwardPlayerIds =
      selectedOutfield
        .filter((candidate) => candidate.role === "Attaccante")
        .map((candidate) => candidate.playerId);

    const confirmedLineup: MatchweekAwardsLineup = {
      goalkeeperPlayerId: confirmedGoalkeeperPlayerId,
      outfieldPlayerIds: confirmedOutfieldPlayerIds,
      defenderPlayerIds: confirmedDefenderPlayerIds,
      forwardPlayerIds: confirmedForwardPlayerIds,
    };

    const confirmedTeamOfWeekPlayers: MatchweekAwardsPlayerSnapshot[] = [
      candidateSnapshot(goalkeeperCandidate),
      ...selectedOutfield.map(candidateSnapshot),
    ];

    setIsPublishing(true);
    setPublicationMessage(null);

    try {
      const goalPostId = goalPost.post?.id;
      if (selectionKeyRef.current !== selectionKey) {
        throw new Error("La competizione o la matchweek è cambiata. Verifica la selezione e riprova.");
      }
      if (!scopeReady) {
        throw new Error("La matchweek non è completa.");
      }
      await FirebaseMatchweekAwardsRepository.save({
        seasonId: currentSeasonId,
        matchweek: effectiveMatchweek,
        reviewedAwardMatchIds,
        ...(dateRange ? { reviewedAwardDateRange: dateRange } : {}),
        suggestedMvpPlayerId: legacySuggestions.suggestedMvpPlayerId,
        confirmedMvpPlayerId,
        confirmedMvpPlayer:
          candidateSnapshot(mvpCandidate),
        suggestedLineup: legacySuggestions.suggestedLineup,
        confirmedLineup,
        confirmedTeamOfWeekPlayers,
        topFiveConfirmed: true,
        playerOfTheWeekConfirmed: true,
        topFiveImageUrl: topFiveImage?.url, topFiveImageKey: topFiveImage?.key,
        playerOfTheWeekImageUrl: playerOfTheWeekImage?.url, playerOfTheWeekImageKey: playerOfTheWeekImage?.key,
        status: "published",
        ludiWeekPublished: true,
        ...(goalPostId ? { ludiWeekInstagramPostIds: { gotw: goalPostId } } : {}),
      });

      if (selectionKeyRef.current !== selectionKey) return;
      setPublicationStatus("published");
      setPublicationMessage(
        "Matchweek Hub pubblicata. Player of the Week e Team of the Week selezionati sono stati salvati nel database.",
      );
    } catch (error) {
      console.error(
        "Errore pubblicazione Matchweek Hub:",
        error,
      );
      if (selectionKeyRef.current !== selectionKey) return;
      setPublicationMessage(
        error instanceof Error ? error.message : "Impossibile pubblicare Matchweek Hub.",
      );
    } finally {
      setIsPublishing(false);
    }
  }

  /*
   * ==========================================================
   * LOADING / ERROR
   * ==========================================================
   */

  const isLoading =
    competitionLoading ||
    teamsLoading ||
    playersLoading ||
    seasonPlayersLoading ||
    standingsLoading ||
    isLoadingPublication;

  const error =
    competitionError ||
    teamsError ||
    playersError ||
    seasonPlayersError ||
    standingsError;

  /*
   * ==========================================================
   * FEATURE DISABILITATA
   * ==========================================================
   */

  if (
    !competitionLoading &&
    !isLudiWeekEnabled
  ) {
    return (
      <AppShell>
        <MessageCard>
          Matchweek Hub non è
          disponibile per questa
          competizione.
        </MessageCard>
      </AppShell>
    );
  }

  /*
   * ==========================================================
   * RENDER
   * ==========================================================
   */

  return (
    <AppShell>
      <div className="space-y-6">
        {/* ====================================================
            HEADER
            ==================================================== */}

        <header className="mt-6 mb-6">
          <p className="text-xs font-black uppercase tracking-[0.18em] text-[#06142E]/40">
            Centro di controllo
          </p>

          <h1 className="mt-1 text-3xl font-black uppercase text-[#06142E]">
            Matchweek Hub
          </h1>

          <p className="mt-1 max-w-2xl text-sm font-bold leading-6 text-[#06142E]/50">
            Il sistema raccoglie i dati dei tabellini; la scelta della Top Five è manuale.
          </p>
        </header>

        {isLoading && (
          <MessageCard>
            Analisi della giornata...
          </MessageCard>
        )}

        {!isLoading &&
          error && (
          <MessageCard
            error
          >
            Impossibile caricare i dati.
          </MessageCard>
        )}

        {!isLoading &&
          !error &&
          !currentSeason && (
          <MessageCard>
            Nessuna stagione attiva.
          </MessageCard>
        )}

        {!isLoading &&
          !error &&
          currentSeason &&
          effectiveMatchweek ===
            null && (
          <MessageCard>
            Matchweek Hub sarà disponibile quando tutte le partite della
            giornata saranno concluse.
          </MessageCard>
        )}

        {!isLoading &&
          !error &&
          effectiveMatchweek !==
            null && (
          <>
            <MatchweekSelector
              matchweeks={
                availableMatchweeks
              }
              selectedMatchweek={
                effectiveMatchweek
              }
              disabled={scopeBusy}
              onChange={setSelectedMatchweek}
            />

            <section className="space-y-3 rounded-[22px] bg-white p-5 shadow-[0_10px_24px_rgba(6,20,46,0.08)]">
              <h2 className="text-xl font-black text-[#06142E]">Partite considerate</h2>
              <label className="block text-sm font-bold text-[#06142E]">
                <select className="mt-1 w-full rounded-xl border border-[#06142E]/15 bg-white p-3" aria-label="Modalità Ludi Week"
                  value={dateMode ? "dates" : "week"} disabled={scopeLocked || scopeBusy || loadedSelectionKey !== selectionKey}
                  onChange={event => changePeriod(event.target.value === "dates", from, to)}>
                  <option value="week">Matchweek – ordinaria</option>
                  <option value="dates">Periodo personalizzato – straordinaria</option>
                </select>
              </label>
              {dateMode && <>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="text-sm font-bold text-[#06142E]">Dal
                    <input type="date" className="mt-1 w-full min-w-0 rounded-xl border border-[#06142E]/15 p-3" value={from}
                      disabled={scopeLocked || scopeBusy || loadedSelectionKey !== selectionKey} onChange={event => changePeriod(true, event.target.value, to)} />
                  </label>
                  <label className="text-sm font-bold text-[#06142E]">Al
                    <input type="date" className="mt-1 w-full min-w-0 rounded-xl border border-[#06142E]/15 p-3" value={to}
                      disabled={scopeLocked || scopeBusy || loadedSelectionKey !== selectionKey} onChange={event => changePeriod(true, from, event.target.value)} />
                  </label>
                </div>
                {!dateRange && <p className="text-sm font-bold text-amber-800">Seleziona un intervallo valido, estremi inclusi.</p>}
                {datePlan && <>
                  <p className="text-sm font-bold text-[#06142E]">{datePlan.matches.length} partite disputate con tabellino pubblicato</p>
                  {!!datePlan.pendingMatchIds.length && <p className="text-sm font-bold text-amber-800">{datePlan.pendingMatchIds.length} gare in attesa di un tabellino valido. Conferma sospesa.</p>}
                  {!!datePlan.invalidMatchIds.length && <p className="text-sm font-bold text-red-700">{datePlan.invalidMatchIds.length} riferimenti o date incoerenti. Conferma sospesa.</p>}
                  {datePlan.matches.map(match => {
                    const name = (id: string | number) => teams.find(team => String(team.id) === String(id))?.name ?? String(id);
                    return <p key={match.id} className="rounded-lg bg-[#06142E]/5 p-2 text-sm text-[#06142E]">{match.date.split("-").reverse().join("/")} · {name(match.homeTeamId)} – {name(match.awayTeamId)} · MW {matches.find(row => row.id === match.id)?.matchweek ?? "—"}</p>;
                  })}
                </>}
              </>}
              {scopeLocked && <p className="text-xs font-bold text-[#06142E]/60">Criterio congelato: i premi già assegnati non cambiano periodo.</p>}
              {!dateMode && !scopeReady && <p className="text-sm font-bold text-amber-800">Matchweek non completa. Puoi utilizzare il periodo personalizzato se non hai ancora assegnato premi.</p>}
            </section>

            {/* =================================================
                PUBBLICAZIONE
                ================================================= */}

            <PublicationCard
              matchweek={
                effectiveMatchweek
              }
              isPublished={
                loadedSelectionKey === selectionKey && publicationStatus ===
                "published"
              }
              isPublishing={
                isPublishing
              }
              instagramStatus={[
                { label: "Goal of the Week", state: goalPost },
              ]}
              onRefreshInstagram={() => setInstagramRefreshKey((value) => value + 1)}
              canPublish={
                canPublishSelection
              }
              missingRequirements={missingPublicationRequirements}
              onPublish={() => {
                void publishLudiWeek();
              }}
            />

            {publicationMessage && (
              <p className="rounded-[14px] bg-white px-4 py-3 text-center text-xs font-black leading-5 text-[#06142E] shadow-[0_8px_20px_rgba(6,20,46,0.08)]">
                {
                  publicationMessage
                }
              </p>
            )}

            {/* =================================================
                COSA ARRIVA DA INSTAGRAM
                ================================================= */}

            <InstagramInfoCard />

            {/* =================================================
                TOP FIVE MANUALE
                ================================================= */}

            <ManualTopFiveCard
              candidates={manualCandidates}
              selectedGoalkeeperPlayerId={confirmedGoalkeeperPlayerId}
              selectedOutfieldPlayerIds={confirmedOutfieldPlayerIds}
              confirmed={topFiveConfirmed}
              disabled={!scopeReady || scopeBusy || isLoadingPublication || loadedSelectionKey !== selectionKey}
              isSaving={isSavingTopFive}
              isComplete={confirmedTopFiveIsComplete}
              onConfirm={() => { void confirmTopFive(); }}
              onClear={() => {
                if (!scopeReady || scopeBusy || topFiveConfirmed || isSavingTopFive || loadedSelectionKey !== selectionKey) return;
                setConfirmedGoalkeeperPlayerId("");
                setConfirmedOutfieldPlayerIds([]);
              }}
              onSelect={(candidate) => {
                if (!scopeReady || scopeBusy || topFiveConfirmed || isSavingTopFive || loadedSelectionKey !== selectionKey) return;
                if (candidate.role === "Portiere") {
                  setConfirmedGoalkeeperPlayerId((current) => current === candidate.playerId ? "" : candidate.playerId);
                  return;
                }
                setConfirmedOutfieldPlayerIds((current) => {
                  if (current.includes(candidate.playerId)) return current.filter((id) => id !== candidate.playerId);
                  return current.length < 4 ? [...current, candidate.playerId] : current;
                });
              }}
            />


            {/* =================================================
                MIGLIOR GIOCATORE - PAPABILI
                ================================================= */}

            <SuggestedMvpCandidatesCard
              candidates={topFiveConfirmed ? mvpCandidates.filter((candidate) => confirmedTopFivePlayerIds.includes(candidate.playerId)) : []}
              disabled={!scopeReady || scopeBusy || !topFiveConfirmed || loadedSelectionKey !== selectionKey}
              confirmed={
                playerOfTheWeekConfirmed
              }
              isSaving={
                isSavingPlayerOfTheWeek
              }
              selectedPlayerId={
                confirmedMvpPlayerId
              }
              onSelect={(playerId) => {
                if (!playerOfTheWeekConfirmed) {
                  setConfirmedMvpPlayerId(playerId);
                }
              }}
              onConfirm={() => {
                void confirmPlayerOfTheWeek();
              }}
            />

            {currentSeasonId && loadedSelectionKey === selectionKey && <GoalOfTheWeekEditor
              key={`${selectionKey}:${dateMode ? `${from}:${to}` : "week"}`}
              disabled={!scopeReady || scopeBusy && !gotwBusy}
              reviewedAwardDateRange={dateRange}
              reviewedAwardMatchIds={reviewedAwardMatchIds}
              onBusyChange={setGotwBusy}
              seasonId={currentSeasonId}
              matchweek={effectiveMatchweek}
              initial={savedGotw}
              onSaved={async next => { if (selectionKeyRef.current === selectionKey) { setSavedGotw(next); await reloadAwardPublication(); } }}
              options={awardMatches.map(match => {
                const report = reports.find(row => row.matchId === match.id);
                const name = (id: string | number) => teams.find(team => String(team.id) === String(id))?.name ?? String(id);
                const scorerIds = goalOfTheWeekScorerIds(match, report, currentSeasonId, effectiveMatchweek);
                return { id: match.id, label: `${dateMode ? match.date.split("-").reverse().join("/") + " · " : ""}${name(match.homeTeamId)} – ${name(match.awayTeamId)}`,
                  players: scorerIds.flatMap(id => {
                    const player = players.find(row => String(row.id) === id);
                    return player ? [{ id, label: `${player.lastName} ${player.firstName}` }] : [];
                  }) };
              }).filter(match => match.players.length > 0)}
            />}

            <section className="rounded-[22px] bg-white p-5 shadow-[0_10px_24px_rgba(6,20,46,0.08)]">
              <h2 className="text-xl font-black text-[#06142E]">Carica contenuti Ludi Week</h2>
              <p className="mt-2 text-xs font-bold leading-5 text-[#06142E]/40">Top Five e Player of the Week vengono caricati dall&apos;Admin. Il Goal of the Week resta su Instagram e non blocca la pubblicazione.</p>
              <div className="mt-4 grid gap-4 md:grid-cols-2">
                <LudiWeekImageUploader label="Top Five" imageUrl={topFiveImage?.url} disabled={!topFiveConfirmed} onUploaded={setTopFiveImage} onRemove={()=>setTopFiveImage(null)} />
                <LudiWeekImageUploader label="Player of the Week" imageUrl={playerOfTheWeekImage?.url} disabled={!playerOfTheWeekConfirmed} onUploaded={setPlayerOfTheWeekImage} onRemove={()=>setPlayerOfTheWeekImage(null)} />
              </div>
            </section>

            {/* =================================================
                OUTPUT AUTOMATICO
                ================================================= */}

            <AutomaticPublicationInfoCard />
          </>
        )}
      </div>
    </AppShell>
  );
}

/*
 * ============================================================
 * MATCHWEEK SELECTOR
 * ============================================================
 */

function MatchweekSelector({
  matchweeks,
  selectedMatchweek,
  onChange,
  disabled = false,
}: {
  disabled?: boolean;
  matchweeks:
    number[];

  selectedMatchweek:
    number;

  onChange:
    (
      matchweek:
        number,
    ) => void;
}) {
  return (
    <section className="rounded-[20px] bg-white p-5 shadow-[0_10px_24px_rgba(6,20,46,0.08)]">
      <label className="text-xs font-black uppercase text-[#06142E]/45">
        Giornata analizzata
      </label>

      <select
        disabled={disabled}
        value={
          selectedMatchweek
        }
        onChange={(
          event,
        ) =>
          onChange(
            Number(
              event.target.value,
            ),
          )
        }
        className="mt-3 h-12 w-full rounded-[13px] border border-[#06142E]/10 bg-white px-4 text-sm font-black text-[#06142E]"
      >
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
    </section>
  );
}

/*
 * ============================================================
 * PUBBLICAZIONE
 * ============================================================
 */

function PublicationCard({
  matchweek,
  isPublished,
  isPublishing,
  canPublish,
  missingRequirements,
  instagramStatus,
  onRefreshInstagram,
  onPublish,
}: {
  matchweek:
    number;

  isPublished:
    boolean;

  isPublishing:
    boolean;

  canPublish:
    boolean;

  missingRequirements: string[];

  instagramStatus: Array<{ label: string; state: { post: InstagramPost | null; isLoading: boolean; error: string | null } }>;
  onRefreshInstagram: () => void;

  onPublish:
    () => void;
}) {
  return (
    <section className="rounded-[22px] bg-[#06142E] p-5 text-white shadow-[0_14px_34px_rgba(6,20,46,0.18)]">
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-[10px] font-black uppercase tracking-[0.17em] text-white/45">
            Matchweek{" "}
            {
              matchweek
            }
          </p>

          <h2 className="mt-1 text-xl font-black uppercase">
            Pubblica Matchweek
          </h2>
        </div>

        <span
          className={`shrink-0 rounded-full px-3 py-1 text-[9px] font-black uppercase ${
            isPublished
              ? "bg-emerald-400/15 text-emerald-300"
              : "bg-white/10 text-white/60"
          }`}
        >
          {isPublished
            ? "Pubblicata"
            : canPublish
              ? "Pronta"
              : "Da completare"}
        </span>
      </div>

      <p className="mt-3 text-xs font-semibold leading-5 text-white/55">
        Conferma definitivamente Top Five e Player of the Week, carica le due immagini e poi pubblica la Matchweek. Il Goal of the Week viene recuperato da Instagram quando disponibile e non blocca la pubblicazione.
      </p>

      <ul className="mt-4 space-y-2 text-xs font-bold">
        {instagramStatus.map(({ label, state }) => (
          <li key={label}>
            {label}: {state.isLoading ? "verifica in corso" : state.error ? "verifica non riuscita" : state.post ? "disponibile" : "da pubblicare su Instagram"}
          </li>
        ))}
      </ul>
      <button type="button" onClick={onRefreshInstagram} disabled={isPublishing} className="mt-3 text-xs font-black underline disabled:opacity-35">
        Verifica nuovamente Instagram
      </button>

      <button
        type="button"
        disabled={
          isPublishing ||
          !canPublish
        }
        onClick={
          onPublish
        }
        className="mt-5 min-h-12 w-full rounded-[14px] bg-white px-5 text-xs font-black uppercase text-[#06142E] transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-35"
      >
        {isPublishing
          ? "Pubblicazione..."
          : isPublished
            ? "Aggiorna Matchweek"
            : "Pubblica Matchweek"}
      </button>

      {!canPublish && (
        <div className="mt-3 text-[11px] font-bold leading-5 text-amber-200/90">
          <p>Per abilitare la pubblicazione manca:</p>
          <ul className="mt-1 list-disc pl-5">
            {missingRequirements.map((requirement) => (
              <li key={requirement}>{requirement}</li>
            ))}
          </ul>
          <p className="mt-2">Il Goal of the Week su Instagram non è obbligatorio.</p>
        </div>
      )}
    </section>
  );
}

/*
 * ============================================================
 * INSTAGRAM
 * ============================================================
 */

function InstagramInfoCard() {
  return (
    <section className="rounded-[20px] border border-[#06142E]/8 bg-white p-5 shadow-[0_8px_20px_rgba(6,20,46,0.06)]">
      <p className="text-[10px] font-black uppercase tracking-[0.17em] text-[#06142E]/35">
        Contenuti editoriali
      </p>

      <h2 className="mt-1 text-lg font-black text-[#06142E]">
        Resta su Instagram
      </h2>

      <div className="mt-4">
        <InstagramBadge
          icon="⚽"
          label="Goal of the Week"
        />
      </div>

      <p className="mt-4 text-xs font-bold leading-5 text-[#06142E]/40">
        Player of the Week e Team of the Week vengono ora selezionati e
        salvati da questa pagina. Il Goal of the Week continua ad arrivare
        dal contenuto editoriale pubblicato su Instagram.
      </p>
    </section>
  );
}

function InstagramBadge({
  icon,
  label,
}: {
  icon:
    string;

  label:
    string;
}) {
  return (
    <div className="rounded-[13px] bg-[#F3F6FB] px-2 py-3 text-center">
      <div className="text-xl">
        {
          icon
        }
      </div>

      <p className="mt-1 text-[9px] font-black uppercase tracking-[0.06em] text-[#06142E]/55">
        {
          label
        }
      </p>
    </div>
  );
}

/*
 * ============================================================
 * MVP - 2/3 PAPABILI
 * ============================================================
 */

function SuggestedMvpCandidatesCard({
  candidates,
  selectedPlayerId,
  onSelect,
  onConfirm,
  disabled = false,
  confirmed = false,
  isSaving = false,
}: {
  candidates: MatchweekAwardCandidate[];
  selectedPlayerId: string;
  onSelect: (playerId: string) => void;
  onConfirm: () => void;
  disabled?: boolean;
  confirmed?: boolean;
  isSaving?: boolean;
}) {
  return (
    <section className="rounded-[22px] bg-white p-5 shadow-[0_10px_24px_rgba(6,20,46,0.08)]">
      <p className="text-[10px] font-black uppercase tracking-[0.17em] text-[#0B5FFF]">
        Scelta manuale
      </p>

      <h2 className="mt-1 text-xl font-black text-[#06142E]">
        Player of the Week
      </h2>

      <p className="mt-2 text-xs font-bold leading-5 text-[#06142E]/40">
        Scegli il Player of the Week esclusivamente tra i cinque giocatori della Top Five confermata. Dopo la conferma la scelta è definitiva.
      </p>

      {candidates.length === 0 ? (
        <p className="mt-5 rounded-[14px] bg-[#F3F6FB] p-4 text-center text-xs font-bold text-[#06142E]/45">
          {disabled ? "Conferma prima la Top Five." : "Nessun candidato disponibile."}
        </p>
      ) : (
        <div className="mt-5 space-y-3">
          <label className="block text-xs font-black text-[#06142E]">
            Player of the Week
            <select
              value={selectedPlayerId}
              disabled={
                disabled ||
                confirmed
              }
              onChange={(event) =>
                onSelect(event.target.value)
              }
              className="mt-2 min-h-12 w-full rounded-[12px] border border-[#06142E]/15 bg-white px-3 text-sm disabled:cursor-not-allowed disabled:opacity-50"
            >
              <option value="">Seleziona il Player of the Week</option>
              {candidates.map((candidate) => <option key={candidate.playerId} value={candidate.playerId}>{candidate.playerName} · {candidate.teamName}</option>)}
            </select>
          </label>
          {candidates.map((candidate, index) => {
            const selected =
              candidate.playerId === selectedPlayerId;
            return (
              <button
                type="button"
                key={candidate.playerId}
                disabled={
                  disabled ||
                  confirmed
                }
                onClick={() => onSelect(candidate.playerId)}
                className={`w-full rounded-[16px] p-4 text-left transition disabled:cursor-not-allowed disabled:opacity-55 ${
                  selected
                    ? "bg-[#06142E] text-white ring-2 ring-[#0B5FFF]"
                    : "bg-[#F3F6FB] text-[#06142E]"
                }`}
              >
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <p className="text-[9px] font-black uppercase tracking-[0.12em] opacity-45">
                      Candidato {index + 1}
                    </p>
                    <p className="mt-1 truncate text-base font-black">
                      {candidate.playerName}
                    </p>
                    <p className="mt-1 text-xs font-bold opacity-50">
                      {candidate.teamName} · {candidate.role}
                    </p>
                  </div>
                  <span className={`rounded-full px-3 py-1 text-[9px] font-black uppercase ${
                    selected
                      ? "bg-white text-[#06142E]"
                      : "bg-white text-[#06142E]/45"
                  }`}>
                    {selected ? "Selezionato" : `Voto ${formatVote(candidate.averageVote)}`}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      <button
        type="button"
        onClick={
          onConfirm
        }
        disabled={
          disabled ||
          confirmed ||
          isSaving ||
          !selectedPlayerId
        }
        className="mt-4 min-h-12 w-full rounded-[13px] bg-[#06142E] px-4 text-xs font-black uppercase text-white disabled:cursor-not-allowed disabled:opacity-35"
      >
        {confirmed
          ? "Player of the Week confermato"
          : isSaving
            ? "Conferma in corso..."
            : "Conferma Player of the Week"}
      </button>
    </section>
  );
}

/*
 * ============================================================
 * TOP FIVE MANUALE
 * ============================================================
 */

function ManualTopFiveCard({
  candidates,
  selectedGoalkeeperPlayerId,
  selectedOutfieldPlayerIds,
  onSelect,
  onClear,
  confirmed,
  disabled,
  isSaving,
  isComplete,
  onConfirm,
}: {
  candidates: ReturnType<typeof MatchweekAwardsEngine.manualTopFive>;
  selectedGoalkeeperPlayerId: string;
  selectedOutfieldPlayerIds: string[];
  onSelect: (candidate: MatchweekAwardCandidate) => void;
  onClear: () => void;
  confirmed: boolean;
  disabled: boolean;
  isSaving: boolean;
  isComplete: boolean;
  onConfirm: () => void;
}) {
  const selectedIds = new Set([selectedGoalkeeperPlayerId, ...selectedOutfieldPlayerIds].filter(Boolean));
  const groups = [
    { title: "MVP della settimana", players: candidates.mvps },
    { title: "Portieri", players: candidates.goalkeepers },
    { title: "Giocatori di movimento", players: candidates.outfield },
  ];
  const rankedIds = new Set(groups.flatMap((group) => group.players.map((candidate) => candidate.playerId)));
  const selectedOutsideLists = candidates.all.filter((candidate) => selectedIds.has(candidate.playerId) && !rankedIds.has(candidate.playerId));
  const unavailableIds = [...selectedIds].filter((id) => !candidates.all.some((candidate) => candidate.playerId === id));
  const locked = confirmed || disabled || isSaving;
  return (
    <section className="rounded-[22px] bg-white p-5 shadow-[0_10px_24px_rgba(6,20,46,0.08)]">
      <p className="text-[10px] font-black uppercase tracking-[0.17em] text-[#0B5FFF]">Team of the Week</p>
      <h2 className="mt-1 text-xl font-black text-[#06142E]">Seleziona la Top Five</h2>
      <p className="mt-2 text-xs font-bold leading-5 text-[#06142E]/40">
        Scegli 1 portiere e 4 giocatori di movimento, in qualsiasi combinazione di difensori e attaccanti.
        Nessuna preselezione automatica. Dopo la conferma la scelta è definitiva.
      </p>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs font-black text-[#06142E]">
        <span>Portieri {selectedGoalkeeperPlayerId ? 1 : 0}/1</span>
        <span>Movimento {selectedOutfieldPlayerIds.length}/4</span>
        {!confirmed && <button type="button" className="text-[#0B5FFF] disabled:opacity-35" onClick={onClear} disabled={locked || selectedIds.size === 0}>Azzera</button>}
      </div>
      {groups.map((group) => (
        <div key={group.title} className="mt-4 rounded-[16px] bg-[#F3F6FB] p-4">
          <h3 className="text-sm font-black uppercase text-[#06142E]">{group.title}</h3>
          <div className="mt-3 space-y-2">
            {group.players.length === 0 && <p className="text-xs font-bold text-[#06142E]/45">Nessun giocatore disponibile.</p>}
            {group.players.map((candidate) => {
              const selected = selectedIds.has(candidate.playerId);
              return <SelectionCandidateRow
                key={candidate.playerId}
                candidate={candidate}
                selected={selected}
                disabled={locked || (candidate.role !== "Portiere" && !selected && selectedOutfieldPlayerIds.length >= 4)}
                onClick={() => onSelect(candidate)}
              />;
            })}
          </div>
        </div>
      ))}
      {(selectedOutsideLists.length > 0 || unavailableIds.length > 0) && (
        <div className="mt-4 rounded-[16px] bg-[#F3F6FB] p-4">
          <h3 className="text-xs font-black uppercase text-[#06142E]">Selezione salvata o fuori elenco</h3>
          <div className="mt-3 space-y-2">
            {selectedOutsideLists.map((candidate) => <SelectionCandidateRow key={candidate.playerId} candidate={candidate} selected disabled onClick={() => undefined} />)}
            {unavailableIds.length > 0 && <p className="text-xs font-bold text-[#06142E]/60">{unavailableIds.length} giocatori selezionati non sono più disponibili nei dati correnti.</p>}
            {!confirmed && <p className="text-xs font-bold text-[#06142E]/60">Azzera la selezione per scegliere nuovamente dai tre elenchi.</p>}
          </div>
        </div>
      )}
      <button type="button" onClick={onConfirm} disabled={locked || !isComplete} className="mt-4 min-h-12 w-full rounded-[13px] bg-[#06142E] px-4 text-xs font-black uppercase text-white disabled:opacity-35">{confirmed ? "Top Five confermata" : isSaving ? "Salvataggio..." : "Conferma Top Five"}</button>
    </section>
  );
}

function SelectionCandidateRow({
  candidate,
  selected,
  disabled = false,
  onClick,
}: {
  candidate: MatchweekAwardCandidate;
  selected: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-pressed={selected}
      onClick={onClick}
      className={`w-full rounded-[12px] px-3 py-3 text-left transition disabled:cursor-not-allowed disabled:opacity-35 ${
        selected
          ? "bg-[#06142E] text-white"
          : "bg-white text-[#06142E]"
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <p className="truncate text-sm font-black">
              {candidate.playerName}
            </p>
            <span className={`rounded-full px-2 py-1 text-[8px] font-black uppercase ${
              selected
                ? "bg-white/15 text-white"
                : "bg-[#06142E]/5 text-[#06142E]/45"
            }`}>
              {candidate.role}
            </span>

          </div>
          <p className={`mt-1 text-[10px] font-bold ${
            selected ? "text-white/50" : "text-[#06142E]/35"
          }`}>
            {candidate.teamName}
          </p>
        </div>
        <span className={`rounded-full px-3 py-1 text-[9px] font-black uppercase ${
          selected
            ? "bg-white text-[#06142E]"
            : "bg-[#F3F6FB] text-[#06142E]/45"
        }`}>
          {`Voto ${formatVote(candidate.averageVote)}`}
        </span>
      </div>
    </button>
  );
}

/*
 * ============================================================
 * PUBBLICAZIONE AUTOMATICA
 * ============================================================
 */

function AutomaticPublicationInfoCard() {
  return (
    <section className="rounded-[20px] border border-emerald-100 bg-emerald-50 p-5">
      <p className="text-[10px] font-black uppercase tracking-[0.17em] text-emerald-700/60">
        Pubblicazione automatica
      </p>

      <h2 className="mt-1 text-lg font-black text-emerald-950">
        Cosa costruisce Matchweek Hub
      </h2>

      <div className="mt-4 grid grid-cols-2 gap-2">
        <AutoItem
          icon="📈"
          label="Top 5"
        />

        <AutoItem
          icon="📉"
          label="Flop 5"
        />

        <AutoItem
          icon="⚽"
          label="Risultati"
        />

        <AutoItem
          icon="📊"
          label="Recap"
        />
      </div>

      <p className="mt-4 text-xs font-bold leading-5 text-emerald-900/55">
        Questi contenuti non vanno scelti manualmente: vengono ricavati
        dai voti, dai risultati, dagli MVP e dalle altre informazioni
        già presenti nei tabellini della giornata.
      </p>
    </section>
  );
}

function AutoItem({
  icon,
  label,
}: {
  icon:
    string;

  label:
    string;
}) {
  return (
    <div className="rounded-[12px] bg-white/80 p-3 text-center">
      <div className="text-lg">
        {
          icon
        }
      </div>

      <p className="mt-1 text-[10px] font-black uppercase text-emerald-950/65">
        {
          label
        }
      </p>
    </div>
  );
}

/*
 * ============================================================
 * MESSAGE CARD
 * ============================================================
 */

function MessageCard({
  children,
  error = false,
}: {
  children:
    ReactNode;

  error?:
    boolean;
}) {
  return (
    <section
      className={`rounded-[20px] p-7 text-center ${
        error
          ? "bg-red-50 text-red-700"
          : "bg-white text-[#06142E]/45"
      }`}
    >
      <p className="text-sm font-bold leading-6">
        {
          children
        }
      </p>
    </section>
  );
}

/*
 * ============================================================
 * FORMAT VOTO
 * ============================================================
 */

function formatVote(
  value:
    number,
): string {
  return new Intl.NumberFormat(
    "it-IT",
    {
      minimumFractionDigits:
        1,

      maximumFractionDigits:
        1,
    },
  ).format(
    value,
  );
}
