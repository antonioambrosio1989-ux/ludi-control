export type WireValue = null | boolean | number | string | WireValue[] | { [key: string]: WireValue };
export const TIMESTAMP_TAG = "$ludiTimestamp";
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}
export function validWireKey(key: string): boolean {
  return key !== "__proto__" && key !== "constructor" && key !== "prototype";
}
export function encodeHallOfChampionsData(value: unknown, timestamp: (value: unknown) => {seconds: number; nanoseconds: number} | null, depth = 0): WireValue {
  if (depth > 20) throw new Error("Archivio non serializzabile: struttura troppo profonda.");
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const ts = timestamp(value);
  if (ts) return { [TIMESTAMP_TAG]: [ts.seconds, ts.nanoseconds] };
  if (Array.isArray(value)) return value.map(item => encodeHallOfChampionsData(item, timestamp, depth + 1));
  if (!isRecord(value)) throw new Error("Archivio non serializzabile: tipo non supportato.");
  const pairs: [string, WireValue][] = [];
  for (const [key, item] of Object.entries(value)) {
    if (!validWireKey(key) || key === TIMESTAMP_TAG) throw new Error("Archivio non serializzabile: chiave riservata.");
    if (item !== undefined) pairs.push([key, encodeHallOfChampionsData(item, timestamp, depth + 1)]);
  }
  return Object.fromEntries(pairs);
}
