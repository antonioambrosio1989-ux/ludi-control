const TEMPORARY_GOALKEEPER_PREFIX =
  "__ludi_temp_gk__";

export type TemporaryMatchGoalkeeper = {
  id: string;
  teamId: string;
  firstName: string;
  lastName: string;
  name: string;
  role: "Portiere";
  temporary: true;
};

function safeDecode(
  value: string,
): string {
  try {
    return decodeURIComponent(
      value,
    );
  } catch {
    return value;
  }
}

export function createTemporaryGoalkeeperId({
  teamId,
  firstName,
  lastName,
}: {
  teamId: string | number;
  firstName: string;
  lastName: string;
}): string {
  const normalizedFirstName =
    firstName.trim();

  const normalizedLastName =
    lastName.trim();

  const nonce =
    typeof crypto !==
      "undefined" &&
    typeof crypto.randomUUID ===
      "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random()
          .toString(36)
          .slice(2)}`;

  return [
    TEMPORARY_GOALKEEPER_PREFIX,
    encodeURIComponent(
      String(teamId),
    ),
    encodeURIComponent(
      normalizedFirstName,
    ),
    encodeURIComponent(
      normalizedLastName,
    ),
    nonce,
  ].join("|");
}

export function parseTemporaryGoalkeeperId(
  playerId: string | number,
): TemporaryMatchGoalkeeper | null {
  const normalizedId =
    String(playerId);

  const parts =
    normalizedId.split("|");

  if (
    parts.length <
      5 ||
    parts[0] !==
      TEMPORARY_GOALKEEPER_PREFIX
  ) {
    return null;
  }

  const teamId =
    safeDecode(
      parts[1] ?? "",
    );

  const firstName =
    safeDecode(
      parts[2] ?? "",
    ).trim();

  const lastName =
    safeDecode(
      parts[3] ?? "",
    ).trim();

  if (
    !teamId ||
    (!firstName &&
      !lastName)
  ) {
    return null;
  }

  return {
    id:
      normalizedId,
    teamId,
    firstName,
    lastName,
    name:
      `${firstName} ${lastName}`.trim(),
    role:
      "Portiere",
    temporary:
      true,
  };
}

export function isTemporaryGoalkeeperId(
  playerId: string | number,
): boolean {
  return (
    parseTemporaryGoalkeeperId(
      playerId,
    ) !==
    null
  );
}


/** Giocatore provvisorio approvato nella formazione; non è un tesserato stagionale. */
const TEMPORARY_LINEUP_GUEST_PREFIX = "__ludi_temp_lineup_guest__";

export type TemporaryLineupGuest = {
  id: string;
  teamId: string;
  name: string;
  role: "Portiere" | "Difensore" | "Attaccante";
  temporary: true;
};

export function createTemporaryLineupGuestId(input: {
  teamId: string;
  guestId: string;
  name: string;
  role: TemporaryLineupGuest["role"];
}): string {
  return [TEMPORARY_LINEUP_GUEST_PREFIX,
    encodeURIComponent(input.teamId), encodeURIComponent(input.guestId),
    encodeURIComponent(input.role), encodeURIComponent(input.name),
  ].join("|");
}

export function parseTemporaryLineupGuestId(value: string | number): TemporaryLineupGuest | null {
  const id = String(value);
  const parts = id.split("|");
  if (parts.length !== 5 || parts[0] !== TEMPORARY_LINEUP_GUEST_PREFIX) return null;
  const teamId = safeDecode(parts[1]);
  const guestId = safeDecode(parts[2]);
  const role = safeDecode(parts[3]);
  const name = safeDecode(parts[4]).trim();
  if (!teamId || !guestId || !name ||
      (role !== "Portiere" && role !== "Difensore" && role !== "Attaccante")) return null;
  return { id, teamId, name, role, temporary: true };
}

export function isTemporaryMatchPlayerId(value: string | number): boolean {
  return isTemporaryGoalkeeperId(value) || parseTemporaryLineupGuestId(value) !== null;
}

/** Archive conversion uses a per-match deterministic SHA-256 guest nonce. */
export function isArchivedMatchPlayerId(value: string | number): boolean {
  if (!parseTemporaryLineupGuestId(value)) return false;
  try {
    return /^archived-[a-f0-9]{64}$/.test(decodeURIComponent(String(value).split("|")[2]));
  } catch { return false; }
}
