import { Timestamp } from "firebase/firestore";
import { auth } from "@/src/lib/firebase";
import { encodeHallOfChampionsData } from "./HallOfChampionsWire";

type WriteAction = "create" | "update" | "delete" | "archive-restore" | "archive-update" | "archive-delete";
export async function writeHallOfChampions(action: WriteAction, id?: string, data?: Record<string, unknown>, archiveToken?: string): Promise<string> {
  const user = auth.currentUser;
  if (!user) throw new Error("Accedi nuovamente come amministratore.");
  const encoded = data === undefined ? undefined : encodeHallOfChampionsData(data, value => value instanceof Timestamp ? {seconds: value.seconds, nanoseconds: value.nanoseconds} : null);
  const response = await fetch("/api/admin/hall-of-champions", {
    method: "POST", cache: "no-store",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` },
    body: JSON.stringify({ action, id, data: encoded, archiveToken }),
  });
  const result = await response.json() as { ok?: boolean; id?: string; error?: string };
  if (!response.ok || result.ok !== true || typeof result.id !== "string") throw new Error(result.error || "Salvataggio Albo d'Oro non riuscito.");
  return result.id;
}
