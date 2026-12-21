import type {
  MatchStatus
} from "@/src/types/MatchStatus";

export type {
  MatchStatus
} from "@/src/types/MatchStatus";

export type MatchType =
  | "regularSeason"
  | "titlePlayoff";

export type Match = {
  id: string;

  seasonId: string;
  matchType?: MatchType;
  matchweek: number;
  matchweekId: string;
  /** Optional organizational placement; sporting matchweek remains unchanged. */
  calendarMatchweek?: number;
  /** New fixture added by recovery: numeric matchweek is compatibility storage, not historical membership. */
  calendarRecovery?: true;

  /** Visual orientation only; canonical team IDs and scores are never swapped. */
  displayInverted?: boolean;

  homeTeamId: string | number;
  awayTeamId: string | number;

  date: string;
  originalScheduledDate?: string;
  time: string;
  venue: string;

  status: MatchStatus;
  published: boolean;

  /*
   * Risultato della partita.
   *
   * - status === "live": punteggio provvisorio;
   * - status === "finished": risultato finale confermato, tabellino in elaborazione;
   * - tabellino pubblicato: risultato definitivo già consolidato.
   */
  homeScore?: number;
  awayScore?: number;

  createdAt?: unknown;
  updatedAt?: unknown;
};

export type CreateMatchInput = {
  seasonId: string;
  matchType?:
    MatchType;
  matchweek: number;
  matchweekId?: string;

  homeTeamId: string;
  awayTeamId: string;

  date: string;
  time: string;
  venue: string;
};

export type UpdateMatchInput = {
  matchId: string;
  matchType?: MatchType;
  matchweek: number;
  matchweekId?: string;

  homeTeamId: string;
  awayTeamId: string;

  date: string;
  time: string;
  venue: string;

  status: MatchStatus;
  published: boolean;

  homeScore?: number;
  awayScore?: number;
};