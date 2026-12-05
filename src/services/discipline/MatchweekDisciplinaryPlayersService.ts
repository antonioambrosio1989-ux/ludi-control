import type { MatchweekDisciplinaryPlayer } from "./DisciplinaryEngine";
import { FirebasePlayerRepository } from "@/src/services/player/FirebasePlayerRepository";
import { FirebaseTeamRepository } from "@/src/services/team/FirebaseTeamRepository";
import { MatchweekDisciplineExtraction } from "./matchweekDisciplineExtraction";
export type { DisciplinaryMatchEvent, DisciplinaryPlayerPerformance, PublishedMatchReportForDiscipline } from "./matchweekDisciplineExtraction";

export const MatchweekDisciplinaryPlayersService = {
  extract: MatchweekDisciplineExtraction.extract,
  async resolveNames(
    disciplinaryPlayers:
      MatchweekDisciplinaryPlayer[],
  ): Promise<
    MatchweekDisciplinaryPlayer[]
  > {
    if (
      disciplinaryPlayers.length === 0
    ) {
      return [];
    }

    const [players, teams] =
      await Promise.all([
        FirebasePlayerRepository.getAll(),
        FirebaseTeamRepository.getAll(),
      ]);

    const playersById =
      new Map(
        players.map((player) => [
          String(player.id),
          player,
        ]),
      );

    const teamsById =
      new Map(
        teams.map((team) => [
          String(team.id),
          team,
        ]),
      );

    return disciplinaryPlayers.map(
      (disciplinaryPlayer) => {
        const player =
          playersById.get(
            String(
              disciplinaryPlayer.playerId,
            ),
          );

        const team =
          teamsById.get(
            String(
              disciplinaryPlayer.teamId,
            ),
          );

        return {
          ...disciplinaryPlayer,

          playerName: player
            ? `${player.firstName} ${player.lastName}`.trim()
            : "Giocatore non trovato",

          teamName:
            team?.name ??
            "Squadra non trovata",
        };
      },
    );
  },
};
