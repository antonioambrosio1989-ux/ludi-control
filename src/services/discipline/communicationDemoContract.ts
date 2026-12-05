import type { CommunicationClubFine, CommunicationSanction, CommunicationWarning } from "../../types/OfficialCommunication";

export const COMMUNICATION_DEMO_PROJECT = "demo-ludi-player-merge-v3";
export const communicationSyntheticId = /^r44comm-[A-Za-z0-9_-]{1,120}$/;
export const communicationDocumentId = /^[A-Za-z0-9_-]{1,180}$/;
export const communicationBodyLimit = 256 * 1024;
export type CommunicationTarget = { seasonId: string; week: number; phase: "regular" | "finalStage" };
export type CommunicationContent = {
  title: string;
  judgeSanctions: CommunicationSanction[];
  directRedSanctions: CommunicationSanction[];
  accumulationSanctions: CommunicationSanction[];
  warnings: CommunicationWarning[];
  clubFines: CommunicationClubFine[];
};
export type CommunicationSnapshot = { version: string | null; communication: Record<string, unknown> | null };
export type CommunicationCommand = CommunicationTarget & (
  { action: "read" } |
  { action: "draft"; expectedVersion: string | null; content: CommunicationContent } |
  { action: "publish"; expectedVersion: string | null; content?: CommunicationContent } |
  { action: "unpublish" | "generate"; expectedVersion: string | null }
);

const fail = (): never => { throw new Error("COMM_INVALID"); };
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) return fail();
  return value as Record<string, unknown>;
}
function text(value: unknown, limit: number, allowEmpty = false): string {
  if (typeof value !== "string" || value.length > limit || (!allowEmpty && !value.trim())) return fail();
  return value.trim();
}
function id(value: unknown, player = false): string {
  if (typeof value !== "string" || !(player ? communicationSyntheticId : communicationDocumentId).test(value)) return fail();
  return value;
}
function integer(value: unknown, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) return fail();
  return value;
}
function rows<T>(value: unknown, map: (row: Record<string, unknown>) => T): T[] {
  if (!Array.isArray(value) || value.length > 200) return fail();
  return value.map(row => map(object(row)));
}
function optionalText(value: unknown, max: number): string | undefined {
  return value === undefined || value === null || value === "" ? undefined : text(value, max);
}
function optionalId(value: unknown): string | undefined {
  return value === undefined || value === null || value === "" ? undefined : id(value);
}
function sanction(row: Record<string, unknown>): CommunicationSanction {
  const reason = optionalText(row.reason, 2000);
  return { id: id(row.id), playerId: id(row.playerId, true), playerName: text(row.playerName, 300),
    teamId: id(row.teamId), teamName: text(row.teamName, 300), suspensionMatches: integer(row.suspensionMatches, 1, 1000),
    ...(reason === undefined ? {} : { reason }) };
}
// Do not forward arbitrary nested fields or Firestore transforms from HTTP.
export function parseCommunicationContent(value: unknown): CommunicationContent {
  const payload = object(value);
  const warnings = rows<CommunicationWarning>(payload.warnings, row => {
    const teamId = optionalId(row.teamId);
    return { id: id(row.id), playerId: id(row.playerId, true), playerName: text(row.playerName, 300),
      teamName: text(row.teamName, 300), ...(teamId === undefined ? {} : { teamId }), yellowCards: integer(row.yellowCards, 0, 1000) };
  });
  const clubFines = rows<CommunicationClubFine>(payload.clubFines, row => {
    const teamId = optionalId(row.teamId);
    const type = row.type;
    if (type !== "walkover" && type !== "facilityDamage" && type !== "other") return fail();
    const amount = row.amount;
    if (amount !== undefined && amount !== null && (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0 || amount > 1e9)) return fail();
    return { id: id(row.id), teamName: text(row.teamName, 300), ...(teamId === undefined ? {} : { teamId }),
      type, reason: text(row.reason, 2000, true), ...(typeof amount === "number" ? { amount } : {}) };
  });
  return { title: text(payload.title, 500), judgeSanctions: rows(payload.judgeSanctions, sanction),
    directRedSanctions: rows(payload.directRedSanctions, sanction), accumulationSanctions: rows(payload.accumulationSanctions, sanction), warnings, clubFines };
}

export function parseCommunicationTarget(value: unknown): CommunicationTarget {
  const row = object(value);
  if (row.phase !== "regular" && row.phase !== "finalStage") return fail();
  return { seasonId: id(row.seasonId, true), week: integer(row.week, 1, 1000), phase: row.phase };
}
export function parseCommunicationCommand(value: unknown): CommunicationCommand {
  const row = object(value);
  const target = parseCommunicationTarget(row);
  const action = row.action;
  if (action === "read") return { ...target, action };
  if (action !== "draft" && action !== "publish" && action !== "unpublish" && action !== "generate") return fail();
  const expectedVersion = row.expectedVersion;
  if (expectedVersion !== null && (typeof expectedVersion !== "string" || !/^\d{1,15}:\d{1,9}$/.test(expectedVersion))) return fail();
  if (action === "generate") {
    if (target.phase !== "finalStage" || row.content !== undefined) return fail();
    return { ...target, action, expectedVersion };
  }
  if (action === "draft") {
    if (target.phase !== "regular") return fail();
    return { ...target, action, expectedVersion, content: parseCommunicationContent(row.content) };
  }
  if (action === "publish") {
    if (target.phase === "finalStage" && row.content !== undefined) return fail();
    return { ...target, action, expectedVersion, ...(row.content === undefined ? {} : { content: parseCommunicationContent(row.content) }) };
  }
  if (row.content !== undefined) return fail();
  return { ...target, action, expectedVersion };
}
