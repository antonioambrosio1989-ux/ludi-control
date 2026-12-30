type JobReference = {
  phase: "regular" | "final";
  seasonId: string;
  matchId: string;
};

export type PublicationFixture = {
  id: string;
  seasonId: string;
  homeTeamId: string;
  awayTeamId: string;
  displayInverted: boolean;
};

type TeamReference = {
  id: string;
  name: string;
  aliasName?: string;
  logoUrl?: string;
};

export function readPublicationFixture(
  id: string,
  value: Record<string, unknown>,
): PublicationFixture {
  return {
    id,
    seasonId: String(value.seasonId ?? "").trim(),
    homeTeamId: String(value.homeTeamId ?? "").trim(),
    awayTeamId: String(value.awayTeamId ?? "").trim(),
    displayInverted: value.displayInverted === true,
  };
}

export function resolvePublicationFixture(
  job: JobReference,
  fixtures: Readonly<Record<JobReference["phase"], ReadonlyMap<string, PublicationFixture>>>,
  teams: ReadonlyMap<string, TeamReference>,
) {
  const match = fixtures[job.phase].get(job.matchId);
  if (!match || match.seasonId !== job.seasonId || !match.homeTeamId || !match.awayTeamId) {
    return null;
  }

  function identify(id: string, fallback: string) {
    const team = teams.get(id);
    return {
      id,
      name: team?.aliasName?.trim() || team?.name?.trim() || fallback,
      logoUrl: team?.logoUrl,
    };
  }

  const home = identify(match.homeTeamId, "Squadra di casa");
  const away = identify(match.awayTeamId, "Squadra ospite");
  return job.phase === "regular" && match.displayInverted
    ? { home: away, away: home }
    : { home, away };
}
