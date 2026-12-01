import { auth } from "@/src/lib/firebase";
import type { HistoricalArchiveAction } from "./historicalArchiveLock";

async function call(input: object): Promise<{ ok: boolean; token?: string; error?: string }> {
  const user = auth.currentUser;
  if (!user) throw new Error("Accedi nuovamente come amministratore.");
  const response = await fetch("/api/admin/historical-archive-lock", {
    method: "POST", cache: "no-store",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` },
    body: JSON.stringify(input),
  });
  const result = await response.json() as { ok: boolean; token?: string; error?: string };
  if (!response.ok || result.ok !== true) throw new Error(result.error || "Blocco archivio non disponibile.");
  return result;
}

export async function acquireHistoricalArchive(operation: HistoricalArchiveAction): Promise<string> {
  const result = await call({ action: "acquire", operation });
  if (!result.token) throw new Error("Token archivio assente: verificare il blocco prima di riprovare.");
  return result.token;
}
export async function releaseHistoricalArchive(token: string): Promise<void> {
  await call({ action: "release", token });
}
export function warnHistoricalArchiveRetained(token: string | null): void {
  if (token) window.alert("Operazione archivio non certificata: il blocco resta attivo. Non riprovare e non rimuoverlo prima di aver verificato i dati e chiuso le operazioni in corso.");
}
