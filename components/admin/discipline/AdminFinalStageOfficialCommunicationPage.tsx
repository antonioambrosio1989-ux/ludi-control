"use client";

import {
  useEffect,
  useMemo,
  useState,
} from "react";

import AppShell from "@/components/ui/AppShell";

import {
  useCompetition,
} from "@/src/contexts/CompetitionContext";

import {
  FirebaseFinalStageMatchRepository,
} from "@/src/services/final-stage/FirebaseFinalStageMatchRepository";

import {
  FirebaseFinalStageMatchReportRepository,
} from "@/src/services/final-stage/FirebaseFinalStageMatchReportRepository";

import {
  FinalStageDisciplinaryPlayersService,
} from "@/src/services/discipline/FinalStageDisciplinaryPlayersService";

import { communicationAdminClient } from "@/src/services/discipline/communicationAdminClient";

import type {
  FinalStageOfficialCommunication,
} from "@/src/types/FinalStageOfficialCommunication";

import type {
  MatchweekDisciplinaryPlayer,
} from "@/src/services/discipline/DisciplinaryEngine";

type Props = {
  finalStageWeek:
    number;
};

export default function AdminFinalStageOfficialCommunicationPage({ finalStageWeek }: Props) {
  const { currentSeason, isLoading: competitionLoading } = useCompetition();
  return <FinalStageCommunicationEditor key={`${currentSeason?.id ?? "none"}:${finalStageWeek}`} seasonId={currentSeason?.id}
    finalStageWeek={finalStageWeek} competitionLoading={competitionLoading} />;
}

function FinalStageCommunicationEditor({ seasonId, finalStageWeek, competitionLoading }: Props & { seasonId?: string; competitionLoading: boolean }) {
  const [version, setVersion] = useState<string | null | undefined>(undefined);

  const [
    players,
    setPlayers,
  ] =
    useState<
      MatchweekDisciplinaryPlayer[]
    >(
      [],
    );

  const [
    playedTeamIds,
    setPlayedTeamIds,
  ] =
    useState<
      string[]
    >(
      [],
    );

  const [
    communication,
    setCommunication,
  ] =
    useState<
      FinalStageOfficialCommunication | null
    >(
      null,
    );

  const [
    loading,
    setLoading,
  ] =
    useState(
      true,
    );

  const [
    saving,
    setSaving,
  ] =
    useState(
      false,
    );

  const [
    message,
    setMessage,
  ] =
    useState<
      string | null
    >(
      null,
    );

  const [
    error,
    setError,
  ] =
    useState<
      string | null
    >(
      null,
    );

  useEffect(
    () => {
      let active =
        true;

      async function load() {
        if (
          competitionLoading ||
          !seasonId
        ) {
          return;
        }

        setLoading(
          true,
        );
        setError(
          null,
        );

        try {
          const [
            matches,
            reports,
            snapshot,
          ] =
            await Promise.all([
              FirebaseFinalStageMatchRepository
                .getBySeason(
                  seasonId,
                ),

              FirebaseFinalStageMatchReportRepository
                .getPublished(),

              communicationAdminClient.read<FinalStageOfficialCommunication>({ seasonId, week: finalStageWeek, phase: "finalStage" }),
            ]);

          const weekData =
            await FinalStageDisciplinaryPlayersService
              .buildWeekData({
                seasonId,
                finalStageWeek,
                matches,
                reports,
              });

          if (
            !active
          ) {
            return;
          }

          setPlayers(
            weekData
              .disciplinaryPlayers,
          );

          setPlayedTeamIds(
            weekData
              .playedTeamIds,
          );

          setCommunication(snapshot.communication);
          setVersion(snapshot.version);
        } catch (
          currentError
        ) {
          console.error(
            currentError,
          );

          if (
            active
          ) {
            setError(
              currentError instanceof
                Error
                ? currentError
                    .message
                : "Impossibile caricare i dati disciplinari Final Stage.",
            );
          }
        } finally {
          if (
            active
          ) {
            setLoading(
              false,
            );
          }
        }
      }

      void load();

      return () => {
        active =
          false;
      };
    },
    [
      competitionLoading,
      seasonId,
      finalStageWeek,
    ],
  );

  const cardCount =
    useMemo(
      () =>
        players.reduce(
          (
            total,
            player,
          ) =>
            total +
            player.yellowCards +
            player.directRedCards,
          0,
        ),
      [
        players,
      ],
    );

  async function generateDraft() {
    if (!seasonId || version === undefined || communication?.status === "published") return;

    setSaving(
      true,
    );
    setError(
      null,
    );
    setMessage(
      null,
    );

    try {
      const snapshot = await communicationAdminClient.mutate<FinalStageOfficialCommunication>({
        seasonId, week: finalStageWeek, phase: "finalStage", action: "generate", expectedVersion: version,
      });
      setVersion(snapshot.version);
      setCommunication(snapshot.communication);

      setMessage(
        `Bozza FS${finalStageWeek} generata correttamente.`,
      );
    } catch (
      currentError
    ) {
      console.error(currentError);
      setVersion(undefined);
      setError(
        currentError instanceof
          Error
          ? currentError.message
          : "Impossibile generare il comunicato Final Stage.",
      );
    } finally {
      setSaving(
        false,
      );
    }
  }

  async function publish() {
    if (!seasonId || !communication || version === undefined || version === null) {
      setError(
        "Genera prima la bozza del comunicato.",
      );
      return;
    }

    setSaving(
      true,
    );
    setError(
      null,
    );
    setMessage(
      null,
    );

    try {
      const snapshot = await communicationAdminClient.mutate<FinalStageOfficialCommunication>({
        seasonId, week: finalStageWeek, phase: "finalStage", action: "publish", expectedVersion: version,
      });
      setVersion(snapshot.version);
      setCommunication(snapshot.communication);

      setMessage(
        `Comunicato FS${finalStageWeek} pubblicato.`,
      );
    } catch (
      currentError
    ) {
      console.error(currentError);
      setVersion(undefined);
      setError(currentError instanceof Error ? currentError.message : "Impossibile pubblicare il comunicato Final Stage.");
    } finally {
      setSaving(
        false,
      );
    }
  }

  async function unpublish() {
    if (!seasonId || !communication || version === undefined || version === null) return;
    setSaving(true); setError(null); setMessage(null);
    try {
      const snapshot = await communicationAdminClient.mutate<FinalStageOfficialCommunication>({
        seasonId, week: finalStageWeek, phase: "finalStage", action: "unpublish", expectedVersion: version,
      });
      setVersion(snapshot.version); setCommunication(snapshot.communication);
      setMessage(`Comunicato FS${finalStageWeek} tornato in bozza.`);
    } catch (currentError) {
      console.error(currentError); setVersion(undefined);
      setError(currentError instanceof Error ? currentError.message : "Impossibile ritirare il comunicato Final Stage.");
    } finally { setSaving(false); }
  }

  return (
    <AppShell>
      <header className="mb-6">
        <p className="text-[10px] font-black uppercase tracking-[0.16em] text-[#06142E]/40">
          Disciplina · Final Stage
        </p>

        <h1 className="mt-1 text-3xl font-black uppercase text-[#06142E]">
          Comunicato FS{
            finalStageWeek
          }
        </h1>
      </header>

      {loading ? (
        <MessageCard>
          Caricamento dati
          disciplinari...
        </MessageCard>
      ) : error ? (
        <MessageCard error>
          {error}
        </MessageCard>
      ) : (
        <>
          <section className="grid grid-cols-3 gap-3">
            <StatCard
              label="Squadre"
              value={
                playedTeamIds
                  .length
              }
            />

            <StatCard
              label="Giocatori"
              value={
                players.length
              }
            />

            <StatCard
              label="Cartellini"
              value={
                cardCount
              }
            />
          </section>

          <section className="mt-4 rounded-[20px] bg-white p-5">
            <p className="text-xs font-black uppercase text-[#06142E]/40">
              Stato
            </p>

            <p className="mt-2 text-lg font-black text-[#06142E]">
              {
                communication
                  ?.status ===
                  "published"
                  ? "Pubblicato"
                  : communication
                    ? "Bozza"
                    : "Non generato"
              }
            </p>

            <div className="mt-4 grid gap-3">
              <button
                type="button"
                onClick={() => {
                  void generateDraft();
                }}
                disabled={saving || version === undefined || communication?.status === "published"}
                className="rounded-[13px] bg-[#146BFF] px-4 py-3 text-xs font-black uppercase text-white disabled:opacity-40"
              >
                {
                  saving
                    ? "Elaborazione..."
                    : communication
                      ? "Rigenera comunicato FS"
                      : "Genera comunicato FS"
                }
              </button>

              <button
                type="button"
                onClick={() => {
                  void (communication?.status === "published" ? unpublish() : publish());
                }}
                disabled={saving || version === undefined || version === null || !communication}
                className="rounded-[13px] bg-[#06142E] px-4 py-3 text-xs font-black uppercase text-white disabled:opacity-40"
              >
                {communication?.status === "published" ? "Torna in bozza" : "Pubblica comunicato"}
              </button>
            </div>
          </section>

          {players.length >
            0 && (
            <section className="mt-4 rounded-[20px] bg-white p-5">
              <h2 className="text-sm font-black uppercase text-[#06142E]">
                Cartellini rilevati
              </h2>

              <div className="mt-3 space-y-2">
                {players.map(
                  (player) => (
                    <article
                      key={
                        `${player.sourceMatchId}-${player.playerId}`
                      }
                      className="rounded-[13px] bg-[#F4F7FB] p-3"
                    >
                      <p className="font-black text-[#06142E]">
                        {
                          player.playerName
                        }
                      </p>

                      <p className="mt-1 text-xs font-bold text-[#06142E]/45">
                        {
                          player.teamName
                        } · 🟨 {
                          player.yellowCards
                        } · 🟥 {
                          player.directRedCards
                        }
                      </p>
                    </article>
                  ),
                )}
              </div>
            </section>
          )}

          {message && (
            <MessageCard>
              {message}
            </MessageCard>
          )}
        </>
      )}
    </AppShell>
  );
}

function StatCard({
  label,
  value,
}: {
  label:
    string;
  value:
    string | number;
}) {
  return (
    <div className="rounded-[16px] bg-white p-4 text-center">
      <p className="text-2xl font-black text-[#06142E]">
        {value}
      </p>

      <p className="mt-1 text-[9px] font-black uppercase text-[#06142E]/40">
        {label}
      </p>
    </div>
  );
}

function MessageCard({
  children,
  error = false,
}: {
  children:
    React.ReactNode;
  error?:
    boolean;
}) {
  return (
    <div
      className={[
        "mt-4 rounded-[16px] p-4 text-center text-sm font-bold",
        error
          ? "bg-red-50 text-red-700"
          : "bg-white text-[#06142E]/55",
      ].join(
        " ",
      )}
    >
      {children}
    </div>
  );
}
